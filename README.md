# solophp.github.io

The source of [solophp.github.io](https://solophp.github.io/), the home page of [SoloPHP](https://github.com/SoloPHP): what Solo is, the package catalog, and the guides to the two starters.

The site is built with [VitePress](https://vitepress.dev) from `docs/`, and `.github/workflows/docs.yml` deploys it to GitHub Pages on every push to `main` that changes `docs/`.

## Run It Locally

```bash
cd docs
npm install
npm run dev       # http://localhost:5173
npm run build     # into docs/.vitepress/dist
```

## Where the Package Docs Live

The [package catalog](https://solophp.github.io/packages.html) links to each library's documentation. Contracts, HTTP Emitter, Rate Limiter and Vite use their GitHub READMEs. The other libraries publish these sites from their own repositories.

| Category | Documentation |
|---|---|
| HTTP kernel | [Application](https://solophp.github.io/Application/), [Router](https://solophp.github.io/Router/), [Container](https://solophp.github.io/Container/) |
| Input | [Input](https://solophp.github.io/Input/), [Validator](https://solophp.github.io/Validator/) |
| Data | [Repository](https://solophp.github.io/Repository/), [Cache](https://solophp.github.io/Cache/) |
| Infrastructure | [Logger](https://solophp.github.io/Logger/), [Dotenv](https://solophp.github.io/Dotenv/), [Event Dispatcher](https://solophp.github.io/Event-Dispatcher/), [Job Queue](https://solophp.github.io/Job-Queue/), [Tokens](https://solophp.github.io/Tokens/), [Auth](https://solophp.github.io/Auth/), [HTTP Client](https://solophp.github.io/HTTP-Client/), [Image](https://solophp.github.io/Image/) |
| Frontend | [Inertia](https://solophp.github.io/Inertia/) |

A project site is served at `/<Repository>/` beside this site, so no page or folder here may take the name of a repository. This site links to the package docs by their full URLs.
