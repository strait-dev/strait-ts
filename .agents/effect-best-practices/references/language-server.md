# Effect Language Server Reference

## Installation

```bash
npm install @effect/language-service --save-dev
```

Add to `tsconfig.json`:
```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@effect/language-service" }]
  }
}
```

## Editor Setup

- **VSCode**: F1 -> "TypeScript: Select TypeScript Version" -> "Use Workspace Version"
- **JetBrains**: Settings -> Languages & Frameworks -> TypeScript -> Use workspace version
- **Neovim**: Configure tsserver with plugin location
- **Emacs**: Set lsp-clients-typescript-plugins

## Configuration Options

```json
{
  "compilerOptions": {
    "plugins": [{
      "name": "@effect/language-service",
      "refactors": { "allEnabled": true },
      "diagnostics": { "allEnabled": true },
      "quickinfo": { "allEnabled": true },
      "completions": { "allEnabled": true }
    }]
  }
}
```

## Key Diagnostics

| Diagnostic | Description |
|------------|-------------|
| `floatingEffect` | Detects unhandled Effect values |
| `missingProvide` | Detects missing service requirements |
| `effectYieldNonEffect` | Detects yielding non-Effect in generator |
| `noFloatingPromises` | Detects unhandled Promises |
| `forbiddenTags` | Detects using forbidden error tags |

## CLI Tools

```bash
npx effect-language-service setup       # Verify installation
npx effect-language-service patch       # Build-time diagnostics
npx effect-language-service unpatch     # Remove build-time diagnostics
npx effect-language-service diagnostics # Project-wide diagnostics
npx effect-language-service overview    # Effect usage summary
npx effect-language-service layerinfo   # Layer dependency analysis
```
