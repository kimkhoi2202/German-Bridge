import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "German Bridge",
    short_name: "German Bridge",
    description:
      "Play German Bridge online with private rooms, flexible 3-12 player tables, bots, ranked results, and polished card-table scoring.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#061513",
    theme_color: "#061513",
    icons: [
      {
        src: "/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
  };
}
