import { expect, it } from "vitest";
import { editArgs, parseEdit, parseView, viewArgs } from "./synctex";

const view = `SyncTeX result begin
Output:/tmp/a file/main.pdf
Page:54
x:206.17
y:379.50
h:70.86
v:381.83
W:453.54
H:10.56
Output:/tmp/a file/main.pdf
Page:55
h:10
v:20
W:30
H:5
SyncTeX result end`;

it("uses argument arrays and preserves spaces and shell metacharacters", () => {
  expect(viewArgs("/tmp/a $(x).tex", "/tmp/a file.pdf", 50, 1)).toEqual(["view", "-i", "50:1:/tmp/a $(x).tex", "-o", "/tmp/a file.pdf"]);
  expect(editArgs("/tmp/a file.pdf", 54, 200, 400)).toEqual(["edit", "-o", "54:200:400:/tmp/a file.pdf"]);
});
it("parses every box in top-left PDF points", () => {
  expect(parseView(view)).toEqual([{ page: 54, left: 70.86, top: 381.83 - 10.56, width: 453.54, height: 10.56 }, { page: 55, left: 10, top: 15, width: 30, height: 5 }]);
});
it("parses an edit path with a colon and a negative column", () => {
  expect(parseEdit("SyncTeX result begin\nInput:/private/tmp/a:b/./main.tex\nLine:50\nColumn:-1\nSyncTeX result end"))
    .toEqual({ input: "/private/tmp/a:b/./main.tex", line: 50 });
});
it("ignores incomplete or invalid records", () => {
  expect(parseView("Page:1\nh:1\nv:2\nW:3\nH:4")).toEqual([]);
  expect(parseView(view.replace("Page:54", "Page:NaN").replace("Page:55", "Page:-1"))).toEqual([]);
  expect(parseEdit("SyncTeX result begin\nInput:/tmp/a.tex\nLine:0\nSyncTeX result end")).toBeNull();
});
