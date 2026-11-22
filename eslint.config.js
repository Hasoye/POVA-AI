import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/SERVICE_ROLE|AI_PROVIDER_API_KEY/]",
          message: "Server secrets may only be read in src/lib/server/env.ts"
        }
      ]
    }
  },
  { files: ["src/lib/server/env.ts"], rules: { "no-restricted-syntax": "off" } },
  // Test and seeding tooling runs in Node only (never bundled for the browser) and may read server secrets.
  { files: ["scripts/**", "tests/**"], rules: { "no-restricted-syntax": "off" } },
  { files: ["scripts/**/*.mjs"], languageOptions: { globals: { process: "readonly", console: "readonly" } } }
);
