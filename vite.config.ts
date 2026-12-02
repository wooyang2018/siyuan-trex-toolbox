import { resolve } from "path"
import { defineConfig } from "vite"
import { viteStaticCopy } from "vite-plugin-static-copy"
import livereload from "rollup-plugin-livereload"
import solidPlugin from 'vite-plugin-solid';
import { svelte } from '@sveltejs/vite-plugin-svelte'
import sveltePreprocess from 'svelte-preprocess'
import zipPack from "vite-plugin-zip-pack";
import fg from 'fast-glob';
import { visualizer } from 'rollup-plugin-visualizer';


const env = process.env;
const isSrcmap = env.VITE_SOURCEMAP === 'inline';
const isDev = env.NODE_ENV === 'development';
const minify = !env.NO_MINIFY;

const outputDir = isDev ? "dev" : "dist";

console.log("isDev=>", isDev);
console.log("isSrcmap=>", isSrcmap);
console.log("outputDir=>", outputDir);

export default defineConfig({
    // 思源运行时把启用的插件以 /plugins/<pluginName>/ 暴露为静态服务路径；
    base: '/plugins/siyuan-trex-toolbox/',

    resolve: {
        alias: {
            "@": resolve(__dirname, "src")
        }
    },

    css: {
        preprocessorOptions: {
            scss: {
                // 使用现代 Sass JS API，消除 legacy-js-api deprecation 警告
                api: 'modern-compiler',
                silenceDeprecations: ['legacy-js-api'],
            },
        },
    },

    plugins: [
        svelte({
            preprocess: sveltePreprocess()
        }),

        solidPlugin(),

        viteStaticCopy({
            targets: [
                {
                    src: "./README*.md",
                    dest: "./",
                },
                {
                    src: "./plugin.json",
                    dest: "./",
                },
                {
                    src: "./preview.png",
                    dest: "./",
                },
                {
                    src: "./icon.png",
                    dest: "./",
                },
                // 思源插件要能把 DSH 接入能力带给用户，因此自带这两样：
                // dsh-bundle 是装进 DSH profile 的包，helper 负责在 DSH 运行时里执行安装
                {
                    src: "./dsh-bundle",
                    dest: "./",
                },
                {
                    // 产物里必须叫 dsh-install-helper.mjs：插件的 dshBootstrapOptions()
                    // 就是按这个名字去 spawn 的，改名会让「接入 DSH」报找不到 helper
                    src: "./scripts/dsh/install-helper.mjs",
                    dest: "./",
                    rename: "dsh-install-helper.mjs",
                },
            ],
        }),
        process.env.ANALYZE_BUNDLE === 'true' &&
        visualizer({
            open: true,
            filename: './tmp/stats.html',
        }),
    ].filter(Boolean),

    define: {
        "process.env.DEV_MODE": JSON.stringify(isDev),
        "process.env.NODE_ENV": JSON.stringify(env.NODE_ENV)
    },

    build: {
        outDir: outputDir,
        emptyOutDir: true,
        minify: minify,
        sourcemap: isSrcmap ? 'inline' : false,

        lib: {
            entry: resolve(__dirname, "src/index.ts"),
            fileName: "index",
            formats: ["cjs"],
        },
        rollupOptions: {
            plugins: [
                ...(
                    isDev ? [
                        livereload(outputDir),
                        {
                            name: 'watch-external',
                            async buildStart() {
                                const files = await fg([
                                    'public/i18n/**',
                                    './README*.md',
                                    './plugin.json'
                                ]);
                                for (let file of files) {
                                    this.addWatchFile(file);
                                }
                            }
                        }
                    ] : [
                        zipPack({
                            inDir: './dist',
                            outDir: './',
                            outFileName: 'package.zip'
                        })
                    ]
                )
            ],

            external: ["siyuan", "process"],

            output: {
                entryFileNames: "[name].js",
                assetFileNames: (assetInfo) => {
                    if (assetInfo.name === "style.css") {
                        return "index.css"
                    }
                    return assetInfo.name
                },
            },
        },
    }
})