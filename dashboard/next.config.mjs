/**
 * Static export: the FORCE API server (src/server/api.ts) serves dashboard/out.
 *
 * Note: Next embeds the RSC flight payload as inline <script> tags. The API
 * server's CSP (`default-src 'self'`, no script-src) blocks inline scripts, so
 * pages hydrate only once that header allows them; this file cannot change it
 * (src/ is out of scope for this phase).
 */
const nextConfig = {
  output: "export",
  images: { unoptimized: true },
  trailingSlash: false,
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
