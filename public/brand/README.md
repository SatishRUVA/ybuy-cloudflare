# Sign-in brand marks

The sign-in buttons load these files. Download each mark from the provider's official brand
resources and save it here as an SVG; follow each brand's usage rules (no recolouring, keep clear space).

| File | Source |
|---|---|
| `google.svg` | Google Identity: "Sign in with Google" branding guidelines → download the standard colour "G" logo |
| `apple.svg` | Apple: "Sign in with Apple" Human Interface Guidelines / Apple Design Resources → logo-only mark (black) |
| `facebook.svg` | Meta Brand Resources → Facebook "f" logo (blue) |

Until a file is present, its button shows the label only. `google.svg` and `facebook.svg` are
in place (standard colour "G"; blue "f" mark). Compare them with the current brand kits before
launch and swap in the originals if they differ. The Apple button appears only when
`auth.providers.apple.enabled` is true in config (currently off: decision 14).
