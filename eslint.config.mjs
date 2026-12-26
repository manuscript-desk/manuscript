import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const backupMessage = "Import the backup through lib/backup or lib/backup/types.";
const backupPattern = String.raw`(?:^|/)lib/backup/(?!(?:index|types)(?:\.ts)?$).`;
const backupRelativePattern = String.raw`^\.\.?/(?:\.\./)*backup/(?!(?:index|types)(?:\.ts)?$).`;
const backupInternals = { regex: backupPattern, message: backupMessage };
const backupRelativeInternals = { regex: backupRelativePattern, message: backupMessage };
const syntaxFor = (pattern, message) => [
  { selector: `ImportExpression[source.value=/${pattern.replaceAll("/", "\\/")}/]`, message },
  { selector: `CallExpression[callee.name='require'][arguments.0.value=/${pattern.replaceAll("/", "\\/")}/]`, message },
];
const backupSyntax = syntaxFor(backupPattern, backupMessage);
const backupRelativeSyntax = syntaxFor(backupRelativePattern, backupMessage);

const storageBoundaries = [
  { files: /^src\/lib\/history\/(?:repository|patch|scope|store|autosave-state)$/, owner: /^src\/lib\/history\//, surface: "lib/history" },
  { files: /^src\/lib\/workspace\/(?:resolve|registry|git|storage|cutover|cutover-files)$/, owner: /^src\/lib\/workspace\//, surface: "lib/workspace" },
  { files: /^src\/experiment-map\/server\/(?:db|docs)$/, owner: /^src\/experiment-map\/server\//, surface: "experiment-map/server/store" },
  { files: /^src\/lib\/latex\/out-grant$/, owner: /^src\/lib\/latex\/(?:workspace|jail|jail\.test|out-grant\.test)\.ts$/, surface: "the LaTeX desk" },
];
const sqliteOwners = new Set([
  "src/experiment-map/server/db.ts",
  "src/experiment-map/tests/helpers.ts",
  "src/lib/browser/engine.test.ts",
  "src/lib/research/library-route.test.ts",
]);
const projectPath = (file) => path.relative(import.meta.dirname, file).split(path.sep).join("/");

const privateStorage = {
  meta: { messages: {
    private: "Import through {{surface}} instead of its private storage modules.",
    sqlite: "Keep node:sqlite in the Experiment Map database and browser database fixtures.",
    fixture: "Use workspaceStorage() or openStorage(workspace()) instead of {{name}} in routes and components.",
  } },
  create(context) {
    const file = context.physicalFilename;
    const importer = projectPath(file);
    const nonTestUi = /^(?:src\/app|src\/components)\//.test(importer) && !/\.test\.[cm]?[jt]sx?$/.test(importer);
    function resolveTarget(node) {
      const name = node?.value ?? (node?.type === "TemplateLiteral" && node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined);
      if (typeof name !== "string") return { name: null, imported: null };
      if (name === "node:sqlite" || name === "sqlite") return { name, imported: null };
      let target;
      try {
        target = name.startsWith("@/") ? path.resolve(import.meta.dirname, "src", name.slice(2))
          : name.startsWith(".") ? path.resolve(path.dirname(file), name)
            : path.isAbsolute(name) ? path.resolve(name) : name.startsWith("file:") ? fileURLToPath(name) : null;
      } catch { return { name, imported: null }; }
      return { name, imported: target ? projectPath(target).replace(/\.[cm]?[jt]sx?$/, "") : null };
    }
    function check(node, specifiers) {
      const { name, imported } = resolveTarget(node);
      if (!name) return;
      if (name === "node:sqlite" || name === "sqlite") {
        if (!sqliteOwners.has(importer)) context.report({ node, messageId: "sqlite" });
        return;
      }
      if (!imported) return;
      const boundary = storageBoundaries.find(({ files }) => files.test(imported));
      if (boundary && !boundary.owner.test(importer)) context.report({ node, messageId: "private", data: boundary });
      if (nonTestUi && /^src\/lib\/workspace(?:\/index)?$/.test(imported) && Array.isArray(specifiers)) {
        for (const spec of specifiers) {
          const id = spec.imported?.name ?? spec.local?.name;
          if (id === "adHocStorage" || id === "asStorage") context.report({ node: spec, messageId: "fixture", data: { name: id } });
        }
      }
    }
    const source = (node) => check(node.source, node.specifiers);
    return {
      ImportDeclaration: source,
      ExportNamedDeclaration: source,
      ExportAllDeclaration: source,
      ImportExpression: source,
      TSImportType: source,
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        const name = node.callee.name ?? node.callee.property?.name ?? node.callee.property?.value;
        if (name === "require" || name === "getBuiltinModule") check(node.arguments[0]);
      },
    };
  },
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}"],
    plugins: { manuscript: { rules: { "private-storage": privateStorage } } },
    rules: { "manuscript/private-storage": "error" },
  },
  {
    files: ["**/*.{ts,tsx,mts,mjs}"],
    ignores: ["src/lib/backup/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [backupInternals] }],
      "no-restricted-syntax": ["error", ...backupSyntax],
    },
  },
  {
    files: ["src/lib/**"],
    ignores: ["src/lib/backup/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [backupInternals, backupRelativeInternals] }],
      "no-restricted-syntax": ["error", ...backupSyntax, ...backupRelativeSyntax],
    },
  },
  {
    files: ["src/components/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [backupInternals, { group: ["@/lib/bibliography/library", "@/lib/bibliography/ledger", "@/lib/bibliography/build", "@/lib/bibliography/service", "@/lib/title/service", "@/lib/thesis/metadata", "@/lib/figures/scan", "@/lib/figures/resolve", "@/lib/figures/ledger", "@/lib/figures/build", "@/lib/figures/files", "@/lib/figures/preview", "@/lib/figures/place", "@/lib/figures/lint", "@/lib/figures/service", "@/lib/figure-style/service"] }] }],
    },
  },
  {
    files: ["src/lib/research/**"],
    rules: {
      "import/order": ["error", {
        groups: [["builtin", "external"], "internal", ["parent", "sibling", "index"]],
        pathGroups: [{ pattern: "@/**", group: "internal" }],
        pathGroupsExcludedImportTypes: ["builtin"],
      }],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);

export default eslintConfig;
