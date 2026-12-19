import path from "node:path";

// Next 16.5.3 tries native SWC first. Give its Windows fallback the absolute
// directory of the matching, pinned WASM package when native modules are blocked.
if (process.platform === "win32") {
  process.env.NEXT_TEST_WASM_DIR ??= path.resolve("node_modules/@next/swc-wasm-nodejs");
}

/** @type {import("next").NextConfig} */
const config = {
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
        ],
      },
    ];
  },
};
export default config;
