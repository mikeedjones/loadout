# Contributing

```bash
npm install
npm test          # compiles, then runs unit + integration tests
npm run compile   # or npm run watch
```

Build and install the extension:

```bash
npx --yes @vscode/vsce package --allow-missing-repository --skip-license -o loadout.vsix
code --install-extension loadout.vsix --force
```
