import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Soft pastel palette: cream, light blue, white
        cream: {
          DEFAULT: "#FDF8F0",
          50: "#FFFEFB",
          100: "#FDF8F0",
          200: "#F8EEDD",
        },
        sky: {
          soft: "#E8F1FB",
          softer: "#F3F8FD",
          accent: "#AFD3F2",
          deep: "#6FA8DC",
        },
        ink: {
          DEFAULT: "#3A3A4A",
          muted: "#7A7A8C",
        },
      },
      borderRadius: {
        card: "1.25rem",
        pill: "9999px",
      },
      boxShadow: {
        card: "0 4px 20px -8px rgba(111, 168, 220, 0.25)",
        soft: "0 2px 10px -4px rgba(58, 58, 74, 0.12)",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
      },
      transitionTimingFunction: {
        smooth: "cubic-bezier(0.4, 0, 0.2, 1)",
      },
    },
  },
  plugins: [],
};

export default config;
