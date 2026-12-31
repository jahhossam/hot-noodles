import test from "node:test";
import assert from "node:assert/strict";
import { createCreatorLibraryVideoProcessor } from "../src/creator-library-video-processor.js";

const dependencies = {
  downloadSource: async () => {},
  scanSource: async () => {},
};

test("Creator Library processor requires an absolute dedicated workspace root", () => {
  assert.throws(
    () => createCreatorLibraryVideoProcessor(dependencies),
    /bounded media-processing profile/,
  );
  assert.throws(
    () => createCreatorLibraryVideoProcessor({ ...dependencies, workspaceRoot: "tmp/creator-library" }),
    /bounded media-processing profile/,
  );
  assert.doesNotThrow(
    () => createCreatorLibraryVideoProcessor({ ...dependencies, workspaceRoot: "/srv/creator-library-processing" }),
  );
});
