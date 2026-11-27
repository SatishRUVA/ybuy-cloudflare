import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      ".open-next/**",
      ".wrangler/**",
      "design/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
      "cloudflare-env.d.ts",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript", "prettier"),
  {
    rules: {
      // Components must go through typed services in src/lib/api — never fixtures directly.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/lib/fixtures", "@/lib/fixtures/*", "**/lib/fixtures/**"],
              message: "Import data through src/lib/api/* services, not fixtures.",
            },
          ],
        },
      ],
      // No inline styles: use tokens/utilities.
      "react/forbid-dom-props": ["error", { forbid: ["style"] }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    files: ["src/lib/api/**"],
    rules: { "no-restricted-imports": "off" },
  },
];

export default config;
