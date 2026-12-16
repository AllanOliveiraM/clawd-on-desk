"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");
const { OFFICIAL_REPOSITORY, getUpdateSource } = require("../src/update-source");
const { compareVersions } = require("../src/updater").__test;

const fork = { clawdUpdateSource: { repository: "someone/clawd-on-desk", tagPrefix: "alive-" } };

describe("update source", () => {
  it("is the official repository unless the build says otherwise", () => {
    for (const pkg of [undefined, {}, null, { clawdUpdateSource: "someone/else" }]) {
      const source = getUpdateSource(pkg);
      assert.equal(source.repository, OFFICIAL_REPOSITORY);
      assert.equal(source.official, true);
      assert.equal(source.versionFromTag("v1.7.0"), "v1.7.0");
    }
  });

  it("is the fork its release workflow built", () => {
    const source = getUpdateSource(fork);
    assert.equal(source.official, false);
    assert.equal(source.releasesUrl, "https://github.com/someone/clawd-on-desk/releases/latest");
    assert.equal(source.versionFromTag("alive-1.7.0.12"), "1.7.0.12");
    assert.equal(source.versionFromTag("v1.7.0"), "v1.7.0");
  });

  it("ignores a repository that could leave github.com's path", () => {
    for (const repository of ["../x", "a/b/c", "a b/c", "https://x/y", "", 5, "a/"]) {
      assert.equal(getUpdateSource({ clawdUpdateSource: { repository, tagPrefix: "alive-" } }).official, true, String(repository));
    }
    assert.equal(getUpdateSource({ clawdUpdateSource: { ...fork.clawdUpdateSource, tagPrefix: "a/b" } }).tagPrefix, "");
  });

  it("orders fork versions: the package's against the tag's", () => {
    assert.equal(compareVersions("1.7.0+alive.12", "1.7.0.12"), 0);
    assert.equal(compareVersions("1.7.0+alive.12", "1.7.0.13"), -1);
    assert.equal(compareVersions("1.7.0+alive.13", "1.8.0.14"), -1);
    assert.equal(compareVersions("1.10.0+alive.1", "1.9.0.99"), 1);
  });
});

describe("fork release workflow", () => {
  const file = path.join(__dirname, "..", ".github", "workflows", "release-deb.yml");
  const text = fs.readFileSync(file, "utf8");
  const workflow = yaml.load(text);

  it("never reacts to an official tag, nor the official build to a fork tag", () => {
    assert.deepEqual(workflow.on.push, { tags: ["alive-*"] });
    const official = yaml.load(fs.readFileSync(path.join(path.dirname(file), "build.yml"), "utf8"));
    assert.deepEqual(official.on.push.tags, ["v*"]);
    assert.match(workflow.jobs.build.if, /github\.repository != 'rullerzhou-afk\/clawd-on-desk'/);
  });

  it("only runs scripts that reach the repository: scripts/ is ignored by default", () => {
    const ignore = fs.readFileSync(path.join(__dirname, "..", ".gitignore"), "utf8").split(/\r?\n/);
    const used = [...new Set(text.match(/scripts\/[\w./-]+\.js/g))];
    assert.ok(used.length >= 2, used.join());
    for (const script of used) assert.ok(ignore.includes(`!${script}`), `${script} is not in the .gitignore exceptions`);
  });

  it("writes the update source the app reads, and only the release job may write", () => {
    assert.match(text, /extraMetadata\.clawdUpdateSource\.repository=\$GITHUB_REPOSITORY/);
    assert.match(text, /extraMetadata\.clawdUpdateSource\.tagPrefix=alive-/);
    assert.deepEqual(workflow.permissions, { contents: "read" });
    assert.equal(workflow.jobs.build.permissions, undefined);
    assert.deepEqual(workflow.jobs.release.permissions, { contents: "write" });
    assert.equal(workflow.jobs.release.if, "startsWith(github.ref, 'refs/tags/alive-')");
  });
});
