import { defineConfig } from "vitepress";

const REPO = "https://github.com/MilanPavel/newmonday";

export default defineConfig({
  base: "/docs/",
  title: "newMonday",
  description: "Documentation for newMonday, a job-search app built on golem.",
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ["node_modules/**"],
  head: [["link", { rel: "icon", href: "/docs/newmonday.svg", type: "image/svg+xml" }]],
  themeConfig: {
    logo: "/newmonday.svg",
    search: { provider: "local" },
    nav: [
      { text: "Homepage", link: "https://newmonday.work/" },
      { text: "Docs", link: "/" },
    ],
    socialLinks: [{ icon: "github", link: REPO }],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "What newMonday is", link: "/" },
          { text: "Screens", link: "/screens" },
          { text: "Feeds and job sites", link: "/feeds" },
          { text: "Setup and running", link: "/running" },
          { text: "Development", link: "/development" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "Sources", link: "/sources" },
          { text: "Test plan", link: "/test-plan" },
        ],
      },
    ],
    editLink: {
      pattern: `${REPO}/edit/main/docs/:path`,
      text: "Edit this page on GitHub",
    },
  },
});
