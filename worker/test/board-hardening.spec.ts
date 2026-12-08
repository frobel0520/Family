import { describe, expect, it } from "vitest";
import { canDelete, MAX_CONTENT_LENGTH } from "../src/routes/board";
import { containsMetadataSignature, ImageUploadError, validateBase64Image } from "../src/image-upload";

function toBase64(bytes: number[]): string {
	return btoa(String.fromCharCode(...bytes));
}

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

describe("board delete permission", () => {
	const member = { isOwner: false, email: "Member@example.com" };

	it("matches authors by email, case-insensitively", () => {
		expect(canDelete(member, { authorEmail: "member@example.com" })).toBe(true);
		expect(canDelete(member, { authorEmail: "other@example.com" })).toBe(false);
	});

	it("does not let a matching display name delete legacy items without authorEmail", () => {
		expect(canDelete(member, {})).toBe(false);
		expect(canDelete({ isOwner: true, email: "owner@example.com" }, {})).toBe(true);
	});

	it("uses the same content limit as editing", () => {
		expect(MAX_CONTENT_LENGTH).toBe(5000);
	});
});

describe("image metadata fail-closed", () => {
	it("rejects a malformed JPEG that still carries an EXIF block", () => {
		// SOI, APP1 "Exif\0\0" with a length that runs past the end of the file
		const bytes = [0xff, 0xd8, 0xff, 0xe1, 0x7f, 0xff, ...ascii("Exif"), 0, 0, ...ascii("GPS")];
		expect(() => validateBase64Image(toBase64(bytes))).toThrow(ImageUploadError);
	});

	it("rejects a malformed PNG that still carries a text chunk", () => {
		const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0x10, 0, ...ascii("tEXt"), ...ascii("Location")];
		expect(() => validateBase64Image(toBase64(bytes))).toThrow(/中繼資料/);
	});

	it("still accepts a malformed image without metadata signatures", () => {
		const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46];
		expect(validateBase64Image(toBase64(bytes)).mimeType).toBe("image/jpeg");
		expect(containsMetadataSignature(new Uint8Array(bytes), "image/jpeg")).toBe(false);
	});
});
