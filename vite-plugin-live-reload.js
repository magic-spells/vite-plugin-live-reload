import { existsSync, watch as fsWatch, createReadStream } from 'node:fs';
import path from 'node:path';

const MIME = {
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.json': 'application/json',
	'.map': 'application/json',
};

/**
 * Vite dev-server plugin for libraries whose demo doubles as a static-deployed
 * site (e.g. local dev + GitHub Pages from the same HTML, loading pre-built
 * bundles via plain <script>/<link> tags).
 *
 * Solves two quirks of running Vite in front of externally-built bundles:
 *
 *   1. Vite's module graph never sees the bundles, so HMR doesn't reload
 *      the page when they change. This plugin watches the dist directory
 *      with `fs.watch` (recursive) and broadcasts `full-reload` over Vite's
 *      HMR WebSocket whenever the rebuild touches a file. Burst writes from
 *      parallel builds are debounced into one reload.
 *
 *   2. Vite intercepts `*.css` requests and rewrites them into JS modules
 *      for its own CSS-HMR, then caches the transformation. For files that
 *      aren't in the module graph the cache is never invalidated, so the
 *      browser keeps getting stale styles forever. This plugin's middleware
 *      intercepts `${urlPrefix}*.css` (and any other configured extensions)
 *      before Vite's CSS pipeline and streams the raw file with
 *      `Content-Type: text/css`, `Cache-Control: no-store`.
 *
 * @param {string|object} options
 *   String shorthand sets `distDir` directly. Object form accepts:
 *   - {string} distDir       (required) Directory to watch and serve raw from.
 *   - {string} [urlPrefix]   URL path that maps to distDir. Defaults to
 *                            `/{basename(distDir)}/`.
 *   - {string[]} [extensions] File extensions to serve raw. Default `['.css']`.
 *   - {number} [debounce]    Debounce window in ms for reload coalescing.
 *                            Default 250.
 * @returns {import('vite').Plugin}
 */
export function liveReload(options) {
	const opts = typeof options === 'string' ? { distDir: options } : options;
	if (!opts || !opts.distDir) {
		throw new Error('@magic-spells/vite-plugin-live-reload: `distDir` is required');
	}
	const distAbs = path.resolve(opts.distDir);
	const urlPrefix = opts.urlPrefix ?? '/' + path.basename(opts.distDir) + '/';
	const extensions = opts.extensions ?? ['.css'];
	const debounceMs = opts.debounce ?? 250;

	return {
		name: '@magic-spells/vite-plugin-live-reload',
		apply: 'serve',
		configureServer(server) {
			// Raw-serve middleware — installed before Vite's CSS transform.
			server.middlewares.use((req, res, next) => {
				if (!req.url) return next();
				const urlPath = req.url.split('?')[0];
				if (!urlPath.startsWith(urlPrefix)) return next();
				const ext = path.extname(urlPath);
				if (!extensions.includes(ext)) return next();
				const filePath = path.join(distAbs, urlPath.slice(urlPrefix.length));
				if (!existsSync(filePath)) return next();
				const mime = MIME[ext] ?? 'application/octet-stream';
				res.setHeader('Content-Type', mime);
				res.setHeader('Cache-Control', 'no-store');
				createReadStream(filePath).pipe(res);
			});

			// Watch dist for rebuild output; debounce and full-reload the page.
			// fs.watch with recursive: true uses FSEvents on macOS and
			// ReadDirectoryChangesW on Windows (native, fast). On Linux it
			// requires polling — for typical dev environments this is fine.
			if (!existsSync(distAbs)) return;
			let timer;
			const watcher = fsWatch(distAbs, { recursive: true }, () => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					server.hot.send({ type: 'full-reload', path: '*' });
				}, debounceMs);
			});
			server.httpServer?.on('close', () => watcher.close());
		},
	};
}

export default liveReload;
