// Site público do Maestro, publicado no GitHub Pages (ver .github/workflows/site.yml).
// Se um dia tiver domínio próprio: troque `site` pelo domínio e apague `base`.
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://jpst-dev.github.io",
  base: "/maestro",
});
