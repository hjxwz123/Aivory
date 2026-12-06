# Distribution licenses

Aivory's own code is licensed under Apache 2.0. The installed components and assets retain their respective licenses. Each frontend build serves the notices and license copies at `/licenses/notices.html`. The desktop archive also includes notices for Pi and the desktop runtime.

## Word equation conversion

Aivory uses the unmodified npm build of mathml2omml 0.5.0 (LGPL-3.0-or-later). The original license, GPL text and corresponding upstream source accompany the module in the distribution. The [upstream source revision](https://github.com/fiduswriter/mathml2omml/tree/0ddeb8b59ff1a97796b25d8f682dfb410febde1d) matches the published npm package. The distribution also includes the BSD 2-Clause notice from [entities 6](https://github.com/fb55/entities/blob/v6.0.0/LICENSE), whose decoder is built into that module.

The app loads `licenses/mathml2omml.mjs` at runtime. For a web deployment, replace that file with a compatible ES module exporting `mml2omml(string): string`. For Electron, check out the source for the corresponding release tag and install the root and desktop dependencies. Build and package the replacement without rebuilding the frontend after copying it:

```bash
VITE_AIVORY_DESKTOP=true VITE_API_BASE=/api npx vite build --outDir dist-desktop
cp /path/to/replacement.mjs dist-desktop/licenses/mathml2omml.mjs
node --input-type=module -e "import { prepareApp } from './desktop/prepare.mjs'; await prepareApp()"
cd desktop
npx electron-builder --config electron-builder.cjs --publish never
```

The plain-text fallback handles unavailable or unsupported equations. Modification and reverse engineering for debugging changes to the LGPL component are permitted under the LGPL.

## Attribution

- The original Aurelia MIT notice is retained for code from the project's initial release.

- Pi SDK and bundled subagent examples originate in [Pi v1.8.0](https://github.com/earendil-works/pi/tree/v1.8.0). The SDK MIT license and the retained Mario Zechner attribution accompany the desktop build.
- Fraunces, Geist, Geist Mono and KaTeX fonts use SIL OFL 1.1. The KaTeX JavaScript library uses MIT.
- GSAP and @gsap/react use the [GSAP Standard License](https://gsap.com/standard-license/).
