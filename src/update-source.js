"use strict";

// Where this build looks for its updates. The official app uses the official
// repository. A fork's release workflow writes its own repository and tag
// prefix into the packaged package.json ("clawdUpdateSource"), so its users are
// offered the fork's next release and not the official app on top of it.

const OFFICIAL_REPOSITORY = "rullerzhou-afk/clawd-on-desk";

function readPackageJson() {
  try {
    return require("../package.json");
  } catch {
    return {};
  }
}

function getUpdateSource(packageJson = readPackageJson()) {
  const raw = packageJson && packageJson.clawdUpdateSource;
  const wanted = raw && typeof raw === "object" ? raw : {};
  const valid = typeof wanted.repository === "string"
    && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(wanted.repository);
  const repository = valid ? wanted.repository : OFFICIAL_REPOSITORY;
  const tagPrefix = valid && typeof wanted.tagPrefix === "string" && /^[A-Za-z0-9._-]{0,32}$/.test(wanted.tagPrefix)
    ? wanted.tagPrefix
    : "";
  return Object.freeze({
    repository,
    tagPrefix,
    official: repository === OFFICIAL_REPOSITORY,
    releasesUrl: `https://github.com/${repository}/releases/latest`,
    // "alive-1.7.0.12" -> "1.7.0.12"; other tags pass through.
    versionFromTag: (tag) => {
      const text = String(tag || "");
      return tagPrefix && text.startsWith(tagPrefix) ? text.slice(tagPrefix.length) : text;
    },
  });
}

module.exports = { OFFICIAL_REPOSITORY, getUpdateSource };
