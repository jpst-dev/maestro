import test from "node:test";
import assert from "node:assert/strict";
import { installers } from "../src/data/downloads.mjs";

const tag = "v1.2.3";
const root = "https://github.com/jpst-dev/maestro/releases/download/v1.2.3/";
const asset = name => ({ name, browser_download_url: root + name });
const release = (...names) => ({ tag_name: tag, assets: names.map(asset) });

test("a lista pública separa edições, instaladores e assinaturas", () => {
  const { version, platforms } = installers(release(
    "ME.Maestro_1.2.3_x64-setup.exe", "Maestro_1.2.3_x64-setup.exe.sig",
    "Maestro_1.2.3_x64-setup.exe", "Maestro_1.2.3_x64_en-US.msi", "latest.json",
    "Maestro_1.2.2_x64-setup.exe", "Maestro_x64.app.tar.gz",
  ));
  assert.equal(version, tag);
  assert.deepEqual(platforms.map(p => p.name), ["Windows"]);
  assert.deepEqual(platforms[0].files.map(f => f.url), [
    root + "Maestro_1.2.3_x64-setup.exe", root + "Maestro_1.2.3_x64_en-US.msi",
  ]);
});

test("distingue as arquiteturas do Mac e o padrão de nome do RPM", () => {
  const { platforms } = installers(release(
    "Maestro_1.2.3_x64.dmg", "Maestro_1.2.3_aarch64.dmg",
    "Maestro-1.2.3-1.x86_64.rpm", "Maestro_1.2.3_amd64.deb", "Maestro_1.2.3_amd64.AppImage",
  ));
  const [mac, linux] = platforms;
  assert.equal(mac.name, "macOS");
  assert.deepEqual(mac.files.map(f => f.label), ["Apple Silicon", "Intel"]);
  assert.ok(mac.files[0].url.endsWith("aarch64.dmg"));
  assert.ok(mac.files[1].url.endsWith("x64.dmg"));
  assert.deepEqual(linux.files.map(f => f.label), ["AppImage", "DEB", "RPM"]);
});

test("não exibe um download incompleto nem inventa um endereço quando a API falha", () => {
  for (const data of [null, {}, { tag_name: tag, assets: {} }, { tag_name: "latest", assets: [] }]) {
    assert.deepEqual(installers(data), { version: null, platforms: [] });
  }
  const data = release("Maestro_1.2.3_x64-setup.exe", "Maestro_1.2.3_amd64.deb");
  data.assets[0].browser_download_url = "https://example.org/outro.exe";
  data.assets.push(null);
  assert.deepEqual(installers(data).platforms.map(p => p.name), ["Linux"]);
});
