/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Workspace packages (@heisei/domain, @heisei/theme, @heisei/validation) ship raw
  // TypeScript source (main/types point at ./src/index.ts), so Next must transpile
  // them itself rather than expecting pre-built JS, same as apps/mobile does via Metro.
  transpilePackages: ['@heisei/domain', '@heisei/theme', '@heisei/validation'],
  webpack: (config) => {
    // @heisei/validation's internal files use explicit NodeNext-style `.js` import
    // specifiers that point at sibling `.ts` files (e.g. `export * from
    // './report-security.js'`, which is actually report-security.ts). Webpack's default
    // resolver looks for a literal .js file and fails; this alias makes it also try the
    // TypeScript source, matching how tsc/Vitest/Wrangler already resolve these imports.
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
};

export default nextConfig;
