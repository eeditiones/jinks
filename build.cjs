const esbuild = require('esbuild');
const path = require('path');
const sass = require('sass');
const fs = require('fs');
const { execSync } = require('child_process');

const workerEntryPoints = [
	'vs/language/json/json.worker.js',
	'vs/language/css/css.worker.js',
	'vs/language/html/html.worker.js',
	'vs/editor/editor.worker.js'
];

const sassOutputDirs = [
    'profiles/theme-base10/resources/css'
];

build({
	entryPoints: workerEntryPoints.map((entry) => `node_modules/monaco-editor/esm/${entry}`),
	bundle: true,
	format: 'esm',
	minify: true,
	outbase: 'node_modules/monaco-editor/esm/',
	outdir: path.join(__dirname, 'resources/scripts/dist')
});

build({
	entryPoints: [
		'resources/scripts/jinn-monaco.js'
	],
	bundle: true,
	format: 'esm',
	minify: true,
	outdir: path.join(__dirname, 'resources/scripts/dist'),
    loader: {
		'.ttf': 'binary'
	}
});

// The ODD editor of generated apps (used when script.odd-editor is 'local'): a self-contained bundle from @teipublisher/odd-editor
fs.mkdirSync('profiles/base10/resources/lib', { recursive: true });
fs.copyFileSync(
    require.resolve('@teipublisher/odd-editor/tei-publisher.js'),
    'profiles/base10/resources/lib/odd-editor.js'
);
// what its Schema view knows about TEI, loaded from beside the script
fs.copyFileSync(
    require.resolve('@teipublisher/odd-editor/tei-index.json'),
    'profiles/base10/resources/lib/tei-index.json'
);

console.log('Compiling SASS for tei-publisher web components');
// Compile SASS for tei-publisher web components
const sassResult = sass.compile('profiles/theme-base10/resources/sass/pico-components.sass', {
    style: 'compressed',
    quietDeps: true,
    silenceDeprecations: ['if-function']
});

// Ensure the output directory exists
sassOutputDirs.forEach(outputDir => {
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }
});

// Write the compiled CSS
sassOutputDirs.forEach(outputDir => {
    fs.writeFileSync(path.join(outputDir, 'pico-components.css'), sassResult.css);
});

// Compile SASS for jinks
console.log('Compiling SASS for jinks');
const sassJinksResult = sass.compile('resources/styles/pico-jinks.sass', {
    style: 'compressed',
    quietDeps: true,
    silenceDeprecations: ['if-function']
});

// Write the compiled CSS
fs.writeFileSync(path.join('resources/styles/pico-jinks.css'), sassJinksResult.css);

// Generate theme documentation
console.log('Generating theme documentation');
try {
    execSync('node profiles/theme-base10/generate-theme-docs.js -c profiles/landing-page/config.json profiles/landing-page/doc', {
        cwd: __dirname,
        stdio: 'inherit'
    });
    execSync('node profiles/theme-base10/generate-theme-docs.js -c profiles/theme-base10/config.json profiles/theme-base10/doc', {
        cwd: __dirname,
        stdio: 'inherit'
    });
} catch (error) {
    console.error('Failed to generate theme documentation:', error.message);
    process.exit(1);
}

/**
 * @param {import ('esbuild').BuildOptions} opts
 */
function build(opts) {
	esbuild.build(opts).then((result) => {
		if (result.errors.length > 0) {
			console.error(result.errors);
		}
		if (result.warnings.length > 0) {
			console.error(result.warnings);
		}
	});
}
