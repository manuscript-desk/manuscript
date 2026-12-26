import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Manuscript",
    short_name: "Manuscript",
    description: "Local LaTeX and Markdown writing desk with Experiment Map and local MCP.",
    start_url: "/",
    display: "standalone",
    background_color: "#FCFBF9",
    theme_color: "#111623",
    icons: [
      { src: "/icon-32.png", sizes: "32x32", type: "image/png" },
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
