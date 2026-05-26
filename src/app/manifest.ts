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
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
