import { defineConfig } from 'vitepress'

const starterGuides = [
  { text: 'Getting Started', link: '/guide/getting-started' },
  { text: 'API Authentication', link: '/guide/authentication' },
  { text: 'Inertia Starter', link: '/guide/inertia' },
  { text: 'Inertia Authentication', link: '/guide/inertia-authentication' }
]

// The user site, served at the root of solophp.github.io. Each package publishes its own docs as a
// project site at /<Repository>/ beside it, so no page or folder here may take a repository's name.
const packageDocs = [
  { text: 'Application', link: 'https://solophp.github.io/Application/' },
  { text: 'Router', link: 'https://solophp.github.io/Router/' },
  { text: 'Container', link: 'https://solophp.github.io/Container/' },
  { text: 'Input', link: 'https://solophp.github.io/Input/' },
  { text: 'Validator', link: 'https://solophp.github.io/Validator/' },
  { text: 'Repository', link: 'https://solophp.github.io/Repository/' },
  { text: 'Cache', link: 'https://solophp.github.io/Cache/' },
  { text: 'Logger', link: 'https://solophp.github.io/Logger/' },
  { text: 'Dotenv', link: 'https://solophp.github.io/Dotenv/' },
  { text: 'Event Dispatcher', link: 'https://solophp.github.io/Event-Dispatcher/' },
  { text: 'Job Queue', link: 'https://solophp.github.io/Job-Queue/' },
  { text: 'Tokens', link: 'https://solophp.github.io/Tokens/' },
  { text: 'Auth', link: 'https://solophp.github.io/Auth/' },
  { text: 'HTTP Client', link: 'https://solophp.github.io/HTTP-Client/' },
  { text: 'Image', link: 'https://solophp.github.io/Image/' },
  { text: 'Inertia', link: 'https://solophp.github.io/Inertia/' }
]

export default defineConfig({
  title: 'SoloPHP',
  description: 'Small, independent PSR packages for PHP. Use one, or all of them together.',

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['meta', { name: 'theme-color', content: '#8b5cf6' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'SoloPHP' }],
    ['meta', { property: 'og:description', content: 'Small, independent PSR packages for PHP. Use one, or all of them together.' }],
    // Link previews (LinkedIn, Slack, X) need an absolute URL to a raster image
    ['meta', { property: 'og:image', content: 'https://solophp.github.io/og-image.png' }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: 'SoloPHP: small, independent PSR packages for PHP' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],

  themeConfig: {
    logo: '/logo.svg',

    nav: [
      { text: 'Guides', items: starterGuides, activeMatch: '^/guide/' },
      { text: 'Packages', link: '/packages' },
      {
        text: 'Docs',
        items: packageDocs
      },
      {
        text: 'Links',
        items: [
          { text: 'GitHub', link: 'https://github.com/SoloPHP' },
          { text: 'Packagist', link: 'https://packagist.org/packages/solophp/' }
        ]
      }
    ],

    sidebar: [
      {
        text: 'Starter Guides',
        items: starterGuides
      },
      {
        text: 'Packages',
        items: [
          { text: 'HTTP Kernel', link: '/packages#http-kernel' },
          { text: 'Input', link: '/packages#input' },
          { text: 'Data', link: '/packages#data' },
          { text: 'Infrastructure', link: '/packages#infrastructure' },
          { text: 'Frontend', link: '/packages#frontend' },
          { text: 'Legacy', link: '/packages#legacy' }
        ]
      },
      {
        text: 'Package Docs',
        collapsed: true,
        items: packageDocs
      }
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/SoloPHP' }
    ],

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2026 SoloPHP'
    },

    search: {
      provider: 'local'
    },

    editLink: {
      pattern: 'https://github.com/SoloPHP/SoloPHP.github.io/edit/main/docs/:path',
      text: 'Edit this page on GitHub'
    }
  }
})
