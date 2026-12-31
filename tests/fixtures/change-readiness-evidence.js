"use strict";

// A standard ZIP/JAR with one regular fixture.txt entry.
const jar = Buffer.from("UEsDBBQAAAAAAAAAISjuQOUFBwAAAAcAAAALAAAAZml4dHVyZS50eHRmaXh0dXJlUEsBAhQDFAAAAAAAAAAhKO5A5QUHAAAABwAAAAsAAAAAAAAAAAAAAIABAAAAAGZpeHR1cmUudHh0UEsFBgAAAAABAAEAOQAAADAAAAAAAA==", "base64");

function mavenConsole(group, artifact, downloaded, pom = "pom.xml") {
  return `[INFO] ------------< ${group}:${artifact} >------------
[INFO]   from ${pom}
[INFO] Downloaded from fixture: https://repo.invalid/${downloaded}
[INFO] --- maven-compiler-plugin:3.8.1:compile (default-compile) @ ${artifact} ---
[INFO] --- surefire:3.5.4:test (default-test) @ ${artifact} ---
[INFO] BUILD SUCCESS
`;
}

function releaseNote(migration, environments) {
  return environments.map(([name, mode]) => `<!-- wl-ddl-release: env=${name} mode=${mode} migration=${migration}${mode === "manual" ? " owner=fixture-dba" : ""} -->`).join("\n");
}

module.exports = { jar, mavenConsole, releaseNote };
