import { describe, expect, it } from "vitest";
import { extractDriveId } from "../src/validation";

describe("extractDriveId", () => {
  it("accepts a raw Drive file id", () => {
    expect(extractDriveId("1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq")).toBe(
      "1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq"
    );
  });

  it("accepts common Drive share links", () => {
    expect(
      extractDriveId(
        "https://drive.google.com/file/d/1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq/view?usp=sharing"
      )
    ).toBe("1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq");
    expect(
      extractDriveId("https://drive.google.com/open?id=1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq")
    ).toBe("1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq");
    expect(
      extractDriveId(
        "https://drive.google.com/uc?id=1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq&export=download"
      )
    ).toBe("1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq");
  });

  it("rejects non-Drive URLs and garbage", () => {
    expect(extractDriveId("https://example.com/video.mp4")).toBeNull();
    expect(
      extractDriveId("https://evil.example/file/d/1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq")
    ).toBeNull();
    expect(extractDriveId("javascript:alert(1)")).toBeNull();
    expect(extractDriveId("short")).toBeNull();
    expect(extractDriveId("")).toBeNull();
    expect(extractDriveId(null)).toBeNull();
  });
});
