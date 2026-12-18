export const repository = "https://github.com/jpst-dev/maestro";

/** @param {{tag_name?: string, assets?: {name: string, browser_download_url: string}[]} | null} release */
export function installers(release) {
  const version = release?.tag_name;
  if (!version || !/^v\d+\.\d+\.\d+$/.test(version) || !Array.isArray(release.assets)) {
    return { version: null, platforms: [] };
  }

  const v = version.slice(1);
  const published = new Map(release.assets.map(asset => [asset?.name, asset?.browser_download_url]));
  // A release contém duas edições, assinaturas e pacotes exclusivos do atualizador.
  const formats = {
    Windows: [["EXE", `Maestro_${v}_x64-setup.exe`], ["MSI", `Maestro_${v}_x64_en-US.msi`]],
    macOS: [["Apple Silicon", `Maestro_${v}_aarch64.dmg`], ["Intel", `Maestro_${v}_x64.dmg`]],
    Linux: [["AppImage", `Maestro_${v}_amd64.AppImage`], ["DEB", `Maestro_${v}_amd64.deb`], ["RPM", `Maestro-${v}-1.x86_64.rpm`]],
  };
  const platforms = Object.entries(formats).map(([name, formats]) => ({
    name,
    files: formats.flatMap(([label, filename]) => {
      const url = `${repository}/releases/download/${version}/${filename}`;
      return published.get(filename) === url ? [{ label, url }] : [];
    }),
  })).filter(platform => platform.files.length);
  return { version, platforms };
}
