import type { MetadataRoute } from "next";

const siteUrl = "https://germanbridge.app";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/play/", "/settings", "/history", "/scorekeeper", "/sign-in"],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
