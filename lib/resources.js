"use strict";

const path = require("path");
const capabilities = require("../files/.wl-skills-bd/capabilities.json");
const { resolveResource } = require("./project-integration.cjs");
const PACKAGE_ROOT = path.resolve(__dirname, "..");

function capabilitiesFor(projectRoot) {
  const manifest = JSON.parse(JSON.stringify(capabilities));
  manifest.skills.items = manifest.skills.items.map((skill) => ({ ...skill, resource: resolveResource({ projectRoot, packageRoot: PACKAGE_ROOT, resourceId: `${skill.installedPath}/SKILL.md` }) }));
  manifest.agentBootstrap = { ...manifest.agentBootstrap, resourceResolution: {
    policy: "project-override-then-executing-package", packageRoot: PACKAGE_ROOT,
    manifest: resolveResource({ projectRoot, packageRoot: PACKAGE_ROOT, resourceId: ".wl-skills-bd/capabilities.json" }),
    ruleCatalog: resolveResource({ projectRoot, packageRoot: PACKAGE_ROOT, resourceId: ".wl-skills-bd/rules/catalog.json" }),
    usage: "installedPath/readingOrder are logical resource IDs. Read task/preflight physical paths or resolve below the executing package files directory; compact does not copy resource bodies into the project.",
  } };
  return manifest;
}

module.exports = { capabilitiesFor };
