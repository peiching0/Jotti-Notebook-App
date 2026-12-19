/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    serverActions: {
      // A full 100,000-character page serialized as JSON can exceed the 1 MB
      // default (every formatting change splits a text node).
      bodySizeLimit: "5mb",
    },
  },
};

export default nextConfig;
