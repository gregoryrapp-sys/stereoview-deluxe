import { describe, expect, it } from "vitest";
import { dropboxRawUrl, isDropboxDownloadHost, parseVideoLink, videoLinkSiteName } from "./videoLinks";

const kind = (url: string) => {
  const link = parseVideoLink(url);
  return "error" in link ? `error: ${link.error}` : link.kind;
};

describe("parseVideoLink", () => {
  it("recognises YouTube in its usual forms", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    ]) {
      const link = parseVideoLink(url);
      expect(link).toMatchObject({ kind: "youtube", id: "dQw4w9WgXcQ" });
    }
    expect(parseVideoLink("https://youtu.be/dQw4w9WgXcQ")).toMatchObject({
      embedUrl: expect.stringContaining("youtube-nocookie.com/embed/dQw4w9WgXcQ"),
      thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    });
  });

  it("recognises Vimeo, keeping an unlisted video's key", () => {
    expect(parseVideoLink("https://vimeo.com/76979871")).toMatchObject({ kind: "vimeo", id: "76979871" });
    const unlisted = parseVideoLink("https://vimeo.com/76979871/abc123ef");
    expect(unlisted).toMatchObject({ embedUrl: expect.stringContaining("h=abc123ef") });
  });

  it("recognises Google Drive files", () => {
    expect(parseVideoLink("https://drive.google.com/file/d/1AbC_dEf/view?usp=sharing")).toMatchObject({
      kind: "gdrive",
      embedUrl: "https://drive.google.com/file/d/1AbC_dEf/preview",
    });
  });

  it("treats Dropbox file links apart and refuses folder links", () => {
    expect(kind("https://www.dropbox.com/scl/fi/a345/Robert-Plant-Spatial.mp4?rlkey=up9&dl=0")).toBe("dropbox");
    expect(kind("https://www.dropbox.com/scl/fo/abc/def?rlkey=x")).toMatch(/not a link to one file/);
  });

  it("tries anything else on https as a video file", () => {
    expect(kind("https://cdn.example.com/films/clip.mp4")).toBe("file");
    expect(kind("https://example.com/watch/123")).toBe("file");
  });

  it("refuses what cannot be played safely", () => {
    expect(kind("http://example.com/a.mp4")).toMatch(/https/);
    expect(kind("not a url")).toMatch(/Not a web address/);
    expect(kind("https://user:pw@example.com/a.mp4")).toMatch(/password/);
  });
});

describe("Dropbox helpers", () => {
  it("turns a share link into its download address", () => {
    expect(dropboxRawUrl("https://www.dropbox.com/scl/fi/a/b.mp4?rlkey=k&dl=0")).toBe(
      "https://www.dropbox.com/scl/fi/a/b.mp4?rlkey=k&raw=1",
    );
  });

  it("accepts only Dropbox's download hosts as resolved addresses", () => {
    expect(isDropboxDownloadHost("ucc5e22ab808f9a21a99105e3f78.dl.dropboxusercontent.com")).toBe(true);
    expect(isDropboxDownloadHost("dl.dropboxusercontent.com.evil.com")).toBe(false);
  });

  it("names the site", () => {
    const link = parseVideoLink("https://www.cdn.example.com/a.mp4");
    expect("error" in link ? "" : videoLinkSiteName(link)).toBe("cdn.example.com");
  });
});

import { linkedVideoOf } from "./videoLinks";

describe("linkedVideoOf", () => {
  const folder = "https://www.dropbox.com/scl/fo/x/y";
  it("plays a pasted link", () => {
    expect(linkedVideoOf({ video_url: "https://youtu.be/dQw4w9WgXcQ", storage_path: "o/p/stereo.jpg" }, null)).toEqual({
      videoLink: "https://youtu.be/dQw4w9WgXcQ",
    });
  });
  it("streams an imported folder's video from Dropbox", () => {
    expect(linkedVideoOf({ dropbox_name: "Clip.MOV", storage_path: "o/p/stereo.jpg" }, folder)).toEqual({
      dropboxVideo: { folderUrl: folder, fileName: "Clip.MOV" },
    });
  });
  it("leaves imported photos and uploaded videos alone", () => {
    expect(linkedVideoOf({ dropbox_name: "a.jpg", storage_path: "o/p/stereo.jpg" }, folder)).toEqual({});
    expect(linkedVideoOf({ dropbox_name: "a.mp4", storage_path: "o/p/stereo.mp4" }, folder)).toEqual({});
    expect(linkedVideoOf({ dropbox_name: "a.mp4", storage_path: "o/p/stereo.jpg" }, null)).toEqual({});
  });
});

import { folderVideoLink, parseFolderVideoLink } from "./videoLinks";

describe("folder video links (copied or moved imported videos)", () => {
  const folder = "https://www.dropbox.com/scl/fo/abc/def?rlkey=k&dl=0";
  it("round-trips the folder and file name", () => {
    const link = folderVideoLink(folder, "Concert night #2.mp4");
    expect(parseFolderVideoLink(link)).toEqual({ folderUrl: folder, fileName: "Concert night #2.mp4" });
    expect(linkedVideoOf({ video_url: link, storage_path: "o/p/stereo.jpg" }, null)).toEqual({
      dropboxVideo: { folderUrl: folder, fileName: "Concert night #2.mp4" },
    });
  });
  it("ignores ordinary links", () => {
    expect(parseFolderVideoLink("https://www.dropbox.com/scl/fi/a/b.mp4?rlkey=k")).toBeNull();
    expect(parseFolderVideoLink("https://example.com/scl/fo/a/b#video=x.mp4")).toBeNull();
  });
});
