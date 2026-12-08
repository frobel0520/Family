import { requireSession } from "../session";
import {
	readJsonArrayFile,
	updateJsonArrayFile,
	putBase64File,
	deleteFileIfExists,
	GithubApiError,
} from "../github-contents";
import { BoardEditError, editBoardPost } from "../board-edit";
import { ImageUploadError, MAX_IMAGE_BYTES, validateBase64Image } from "../image-upload";
import { jsonResponse } from "../response";
import { excerpt, notifyAll, notifyEmail } from "../notify";
import { imageProxyUrl } from "../image-url";
import { avatarForStoredAuthor, listProfiles, type Profile } from "../profiles";
import {
	isReactionEmoji,
	summarizeReactions,
	toggleReaction,
	type ReactionSummary,
	type StoredReaction,
} from "../reactions";

/** 一則貼文/留言最多幾張圖（前端也擋一次，這裡是後端保險）。 */
const MAX_IMAGES = 9;

interface BoardComment {
	id: string;
	author: string;
	authorEmail?: string; // 刪除權限用 email 比對（暱稱可改，名字比對會失效）；舊資料沒有
	avatar?: string;
	content: string; // 有附圖時可以是空字串
	imagePath?: string | null; // 舊資料的單張附圖路徑；新資料改用 imagePaths
	imagePaths?: string[]; // 附圖的 repo 相對路徑（images/board/comments/<id>-<n>.jpg）；回前端轉簽章網址
	createdAt: string;
}

interface BoardPost {
	id: string;
	author: string;
	authorEmail?: string; // 同上；舊資料沒有這個欄位，fallback 比對名字
	avatar?: string; // 舊資料沒有這個欄位，前端會用名字首字當替代頭像
	content: string; // 有附圖時可以是空字串
	imagePath?: string | null; // 舊資料的單張附圖路徑；新資料改用 imagePaths
	imagePaths?: string[]; // 附圖的 repo 相對路徑（images/board/<id>-<n>.jpg）；回前端轉簽章網址
	createdAt: string;
	updatedAt: string;
	comments?: BoardComment[];
	reactions?: StoredReaction[]; // 表情回應（一人一列）；回前端時換成不含 email 的彙總
}

/** 舊資料只有單張 `imagePath`，新資料是 `imagePaths`；一律攤成陣列。 */
function imagePathsOf(item: { imagePath?: string | null; imagePaths?: string[] }): string[] {
	if (item.imagePaths?.length) return item.imagePaths;
	return item.imagePath ? [item.imagePath] : [];
}

async function imageUrlsOf(
	request: Request,
	env: Env,
	item: { imagePath?: string | null; imagePaths?: string[] },
): Promise<string[]> {
	const urls = await Promise.all(imagePathsOf(item).map((p) => imageProxyUrl(request, p, env.JWT_SECRET)));
	return urls.filter((u): u is string => Boolean(u));
}

/**
 * 存的是 repo 相對路徑，回前端轉成登入者才能用的簽章轉發網址（貼文/留言都不可改圖，不用版本參數）。
 * `imageUrl` 只是為了相容還沒重新載入的舊前端（多張圖時給第一張），新前端只看 `imageUrls`。
 */
async function withImageUrl(
	request: Request,
	env: Env,
	post: BoardPost,
	profiles: Profile[],
	viewerEmail?: string,
): Promise<
	Omit<BoardPost, "reactions"> & {
		imageUrl: string | null;
		imageUrls: string[];
		reactions: ReactionSummary[];
		comments?: (BoardComment & { imageUrl: string | null; imageUrls: string[] })[];
	}
> {
	const imageUrls = await imageUrlsOf(request, env, post);
	const avatar = await avatarForStoredAuthor(request, env, profiles, {
		authorEmail: post.authorEmail,
		authorName: post.author,
		avatar: post.avatar,
	});
	return {
		...post,
		avatar: avatar ?? undefined,
		imageUrl: imageUrls[0] ?? null,
		imageUrls,
		reactions: summarizeReactions(post.reactions, profiles, viewerEmail),
		comments: post.comments
			? await Promise.all(
					post.comments.map(async (c) => {
						const commentUrls = await imageUrlsOf(request, env, c);
						const commentAvatar = await avatarForStoredAuthor(request, env, profiles, {
							authorEmail: c.authorEmail,
							authorName: c.author,
							avatar: c.avatar,
						});
						return { ...c, avatar: commentAvatar ?? undefined, imageUrl: commentUrls[0] ?? null, imageUrls: commentUrls };
					}),
				)
			: undefined,
	};
}

/**
 * 從 request body 收圖：新前端送 `imagesBase64` 陣列，舊前端送單張 `imageBase64`（相容）。
 * 超過 MAX_IMAGES 直接截掉多的。
 */
function collectImages(body: { imageBase64?: string; imagesBase64?: unknown }): string[] {
	const list = Array.isArray(body.imagesBase64)
		? body.imagesBase64.filter((x): x is string => typeof x === "string" && x.length > 0)
		: typeof body.imageBase64 === "string" && body.imageBase64.length > 0
			? [body.imageBase64]
			: [];
	return list.slice(0, MAX_IMAGES);
}

/** 依序驗證並把圖片存進 repo（一張一個 commit）。先全部驗證完才寫入，避免半套 commit。 */
async function putImages(env: Env, images: string[], pathFor: (index: number) => string, message: string): Promise<string[]> {
	const validated = images.map((image) => validateBase64Image(image, MAX_IMAGE_BYTES).base64);
	const paths: string[] = [];
	for (const [index, base64] of validated.entries()) {
		const path = pathFor(index);
		await putBase64File(env, path, base64, message);
		paths.push(path);
	}
	return paths;
}

/** 刪貼文或留言後，盡力清除 Family-data 中對應的 images/board/... 附圖（單檔失敗不影響刪除結果）。 */
async function deleteBoardImagesBestEffort(env: Env, paths: readonly string[], message: string): Promise<void> {
	const uniqueBoardPaths = [...new Set(paths)].filter((p) => p.startsWith("images/board/") && !p.includes(".."));
	for (const path of uniqueBoardPaths) {
		try {
			await deleteFileIfExists(env, path, message);
		} catch {
			// Best-effort cleanup: never fail post/comment deletion after board.json succeeded.
		}
	}
}

/** 通知內文：沒文字時用照片張數描述。 */
function imageSummary(count: number): string {
	return count > 1 ? `📷 傳了 ${count} 張照片` : "📷 傳了一張照片";
}

/**
 * 刪除權限：擁有者一律可以；其他人用 authorEmail 比對。
 * 舊資料沒有 authorEmail 時只有擁有者能刪：顯示名稱可以改成別人的暱稱，不能當身分（與編輯規則一致）。
 */
export function canDelete(session: { isOwner: boolean; email: string }, target: { authorEmail?: string }): boolean {
	if (session.isOwner) return true;
	return Boolean(target.authorEmail) && target.authorEmail === session.email.toLowerCase();
}

/** 貼文與留言的字數上限，與編輯（board-edit.ts）一致。 */
export const MAX_CONTENT_LENGTH = 5000;

export async function handleListBoardPosts(request: Request, env: Env): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	const [posts, profiles] = await Promise.all([
		readJsonArrayFile<BoardPost>(env, "data/board.json"),
		listProfiles(env),
	]);
	posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return jsonResponse(
		await Promise.all(posts.map((p) => withImageUrl(request, env, p, profiles, auth.session.email))),
	);
}

export async function handleCreateBoardPost(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	let body: { content?: string; imageBase64?: string; imagesBase64?: unknown };
	try {
		body = await request.json();
	} catch {
		return jsonResponse({ error: "Invalid JSON body" }, 400);
	}

	const content = typeof body.content === "string" ? body.content.trim() : "";
	const images = collectImages(body);
	if (!content && images.length === 0) {
		return jsonResponse({ error: "貼文要有文字或圖片" }, 400);
	}
	if (content.length > MAX_CONTENT_LENGTH) {
		return jsonResponse({ error: `貼文最多 ${MAX_CONTENT_LENGTH} 字` }, 400);
	}

	const postId = crypto.randomUUID();

	// 先傳圖，圖傳失敗就整篇不發（不會出現「有貼文沒圖」的半套狀態）
	let imagePaths: string[];
	try {
		imagePaths = await putImages(
			env,
			images,
			(i) => `images/board/${postId}-${i + 1}.jpg`,
			`board: image for post by ${auth.session.name}`,
		);
	} catch (err) {
		if (err instanceof ImageUploadError) {
			return jsonResponse({ error: err.message }, err.status);
		}
		throw err;
	}

	const now = new Date().toISOString();
	const newPost: BoardPost = {
		id: postId,
		author: auth.session.name,
		authorEmail: auth.session.email.toLowerCase(),
		avatar: auth.session.avatar,
		content,
		imagePaths,
		createdAt: now,
		updatedAt: now,
		comments: [],
	};

	await updateJsonArrayFile<BoardPost>(
		env,
		"data/board.json",
		(posts) => [...posts, newPost],
		`board: new post by ${auth.session.name}`,
	);

	ctx.waitUntil(
		notifyAll(
			env,
			{
				title: `📌 ${auth.session.name} 發了新貼文`,
				body: content ? excerpt(content) : imageSummary(images.length),
				url: "/Family/#/board",
				tag: "board",
				icon: auth.session.avatar,
			},
			auth.session.email,
		),
	);

	return jsonResponse(await withImageUrl(request, env, newPost, await listProfiles(env), auth.session.email), 201);
}

/** 刪貼文：只有貼文本人或擁有者（isOwner）可以刪。 */
export async function handleDeleteBoardPost(request: Request, env: Env): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	let body: { id?: string };
	try {
		body = await request.json();
	} catch {
		return jsonResponse({ error: "Invalid JSON body" }, 400);
	}
	if (!body.id || typeof body.id !== "string") {
		return jsonResponse({ error: "Missing 'id'" }, 400);
	}

	const posts = await readJsonArrayFile<BoardPost>(env, "data/board.json");
	const target = posts.find((p) => p.id === body.id);
	if (!target) {
		return jsonResponse({ error: "Post not found" }, 404);
	}
	if (!canDelete(auth.session, target)) {
		return jsonResponse({ error: "只能刪除自己的貼文" }, 403);
	}

	await updateJsonArrayFile<BoardPost>(
		env,
		"data/board.json",
		(list) => list.filter((p) => p.id !== body.id),
		`board: delete post by ${target.author} (removed by ${auth.session.name})`,
	);

	const imagesToDelete = [
		...imagePathsOf(target),
		...(target.comments ?? []).flatMap((c) => imagePathsOf(c)),
	];
	await deleteBoardImagesBestEffort(
		env,
		imagesToDelete,
		`board: delete image for removed post by ${target.author}`,
	);

	return jsonResponse({ ok: true });
}

/** Edit text only; never upload images or notify members for an edit. */
export async function handleEditBoardPost(request: Request, env: Env): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;
	let body: unknown;
	try { body = await request.json(); }
	catch { return jsonResponse({ error: "Invalid JSON body" }, 400); }
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return jsonResponse({ error: "Invalid edit body" }, 400);
	}
	const { id, content, expectedUpdatedAt } = body as Record<string, unknown>;
	if (typeof id !== "string" || !id || typeof content !== "string" ||
		typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt || content.length > 5000) {
		return jsonResponse({ error: "需要貼文、文字（最多 5000 字）與原始版本" }, 400);
	}
	try {
		const posts = await updateJsonArrayFile<BoardPost>(env, "data/board.json",
			list => editBoardPost(list, auth.session.email, { id, content, expectedUpdatedAt }),
			"board: edit post text");
		const post = posts.find(item => item.id === id)!;
		return jsonResponse({ id: post.id, content: post.content, updatedAt: post.updatedAt });
	} catch (error) {
		if (error instanceof BoardEditError) return jsonResponse({ error: error.message }, error.status);
		if (error instanceof GithubApiError && (error.status === 409 || error.status === 422)) {
			return jsonResponse({ error: "貼文有其他更新，請重新載入後再編輯；你的草稿仍保留在此" }, 409);
		}
		return jsonResponse({ error: "暫時無法儲存貼文，請稍後重試" }, 503);
	}
}

/** 在貼文底下留言。 */
export async function handleCreateBoardComment(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	let body: { postId?: string; content?: string; imageBase64?: string; imagesBase64?: unknown };
	try {
		body = await request.json();
	} catch {
		return jsonResponse({ error: "Invalid JSON body" }, 400);
	}
	if (!body.postId || typeof body.postId !== "string") {
		return jsonResponse({ error: "Missing 'postId'" }, 400);
	}
	const content = typeof body.content === "string" ? body.content.trim() : "";
	const images = collectImages(body);
	if (!content && images.length === 0) {
		return jsonResponse({ error: "留言要有文字或圖片" }, 400);
	}
	if (content.length > MAX_CONTENT_LENGTH) {
		return jsonResponse({ error: `留言最多 ${MAX_CONTENT_LENGTH} 字` }, 400);
	}
	const postId = body.postId;
	const commentId = crypto.randomUUID();

	// 先確認貼文存在再傳圖，避免留言失敗卻在 repo 留下孤兒圖片
	if (images.length > 0) {
		const existing = await readJsonArrayFile<BoardPost>(env, "data/board.json");
		if (!existing.some((p) => p.id === postId)) {
			return jsonResponse({ error: "Post not found" }, 404);
		}
	}

	// 先傳圖，圖傳失敗就整則留言不送出
	let imagePaths: string[];
	try {
		imagePaths = await putImages(
			env,
			images,
			(i) => `images/board/comments/${commentId}-${i + 1}.jpg`,
			`board: comment image by ${auth.session.name}`,
		);
	} catch (err) {
		if (err instanceof ImageUploadError) {
			return jsonResponse({ error: err.message }, err.status);
		}
		throw err;
	}

	const newComment: BoardComment = {
		id: commentId,
		author: auth.session.name,
		authorEmail: auth.session.email.toLowerCase(),
		avatar: auth.session.avatar,
		content,
		imagePaths,
		createdAt: new Date().toISOString(),
	};

	let found = false;
	await updateJsonArrayFile<BoardPost>(
		env,
		"data/board.json",
		(posts) => {
			found = false;
			return posts.map((p) => {
				if (p.id !== postId) return p;
				found = true;
				return { ...p, comments: [...(p.comments ?? []), newComment] };
			});
		},
		`board: comment by ${auth.session.name}`,
	);
	if (!found) {
		return jsonResponse({ error: "Post not found" }, 404);
	}

	ctx.waitUntil(
		notifyAll(
			env,
			{
				title: `💬 ${auth.session.name} 在佈告欄留言`,
				body: content ? excerpt(content) : imageSummary(images.length),
				url: "/Family/#/board",
				tag: "board",
				icon: auth.session.avatar,
			},
			auth.session.email,
		),
	);

	const commentUrls = await imageUrlsOf(request, env, newComment);
	return jsonResponse({ ...newComment, imageUrl: commentUrls[0] ?? null, imageUrls: commentUrls }, 201);
}

/**
 * 按／取消表情回應。一人一則貼文只留一個表情（見 reactions.ts），所以這裡是 toggle 而不是新增。
 * 只通知貼文作者本人（全家群發的話，一個 👍 就吵到所有人）。
 */
export async function handleToggleBoardReaction(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	let body: { postId?: string; emoji?: string };
	try {
		body = await request.json();
	} catch {
		return jsonResponse({ error: "Invalid JSON body" }, 400);
	}
	if (!body.postId || typeof body.postId !== "string") {
		return jsonResponse({ error: "Missing 'postId'" }, 400);
	}
	if (!isReactionEmoji(body.emoji)) {
		return jsonResponse({ error: "不支援的表情" }, 400);
	}
	const { postId, emoji } = body;

	let target: BoardPost | null = null;
	let updated: StoredReaction[] = [];
	await updateJsonArrayFile<BoardPost>(
		env,
		"data/board.json",
		(posts) => {
			target = null;
			updated = [];
			return posts.map((p) => {
				if (p.id !== postId) return p;
				target = p;
				updated = toggleReaction(p.reactions ?? [], emoji, {
					email: auth.session.email,
					name: auth.session.name,
				});
				return { ...p, reactions: updated };
			});
		},
		`board: reaction ${emoji} by ${auth.session.name}`,
	);
	if (!target) {
		return jsonResponse({ error: "Post not found" }, 404);
	}
	const post: BoardPost = target;

	const added = updated.some((r) => r.email === auth.session.email.toLowerCase() && r.emoji === emoji);
	if (added && post.authorEmail && post.authorEmail !== auth.session.email.toLowerCase()) {
		ctx.waitUntil(
			notifyEmail(env, post.authorEmail, {
				title: `${emoji} ${auth.session.name} 回應了你的貼文`,
				body: post.content ? excerpt(post.content, 60) : "（照片貼文）",
				url: "/Family/#/board",
				tag: "board-reaction",
				icon: auth.session.avatar,
			}),
		);
	}

	return jsonResponse({ reactions: summarizeReactions(updated, await listProfiles(env), auth.session.email) });
}

/** 刪留言：只有留言本人或擁有者（isOwner）可以刪。 */
export async function handleDeleteBoardComment(request: Request, env: Env): Promise<Response> {
	const auth = await requireSession(request, env);
	if ("response" in auth) return auth.response;

	let body: { postId?: string; commentId?: string };
	try {
		body = await request.json();
	} catch {
		return jsonResponse({ error: "Invalid JSON body" }, 400);
	}
	if (!body.postId || typeof body.postId !== "string" || !body.commentId || typeof body.commentId !== "string") {
		return jsonResponse({ error: "Missing 'postId' or 'commentId'" }, 400);
	}
	const { postId, commentId } = body;

	const posts = await readJsonArrayFile<BoardPost>(env, "data/board.json");
	const post = posts.find((p) => p.id === postId);
	if (!post) {
		return jsonResponse({ error: "Post not found" }, 404);
	}
	const target = (post.comments ?? []).find((c) => c.id === commentId);
	if (!target) {
		return jsonResponse({ error: "Comment not found" }, 404);
	}
	if (!canDelete(auth.session, target)) {
		return jsonResponse({ error: "只能刪除自己的留言" }, 403);
	}

	await updateJsonArrayFile<BoardPost>(
		env,
		"data/board.json",
		(list) =>
			list.map((p) =>
				p.id === postId ? { ...p, comments: (p.comments ?? []).filter((c) => c.id !== commentId) } : p,
			),
		`board: delete comment by ${target.author} (removed by ${auth.session.name})`,
	);

	await deleteBoardImagesBestEffort(
		env,
		imagePathsOf(target),
		`board: delete image for removed comment by ${target.author}`,
	);

	return jsonResponse({ ok: true });
}

