import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // The build checks only the app's own code, so a type error in a test or a script cannot stop the Mac app from updating; npm run typecheck checks everything.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  turbopack: {
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
