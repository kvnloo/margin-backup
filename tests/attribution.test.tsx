/**
 * "Built with Margin" attribution: a footer link on rendered pages and one
 * line appended to llms.txt, llms-full.txt and every generated .md page.
 * On by default; `attribution: false` under the docs.json extension key
 * removes it. The unit half covers the schema, the gate and the footer;
 * the DB half exercises the real .md and index surfaces on a seeded site.
 */
import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { DocsFooter } from "@/components/docs-footer"
import { db, schema } from "@/db"
import {
    ATTRIBUTION_MARKDOWN_LINE,
    ATTRIBUTION_URL,
    attributionEnabled,
} from "@/lib/agent.config"
import { llmsFullResponse, llmsIndexResponse } from "@/lib/llms-index"
import { CONFIG_EXTENSION_KEY, docsConfigSupersetSchema } from "@/types/docs"
import { getDocsMarkdown } from "../src/routes/{$}[.]md"
import { hasDocsDb, requestFor } from "./context"
import { siteHost } from "./site-hosts"

vi.mock("#docs-extensions", () => import("./site-hosts"))

const ATTRIBUTION_HREF = `${ATTRIBUTION_URL}/?ref=docs.example.com`

describe("x-margin.attribution setting", () => {
    it("is a boolean under the extension key, on by default", () => {
        expect(
            docsConfigSupersetSchema.parse({
                name: "Docs",
                [CONFIG_EXTENSION_KEY]: { attribution: false },
            })[CONFIG_EXTENSION_KEY]?.attribution,
        ).toBe(false)
    })

    it("is on without config and off with x-margin.attribution: false", () => {
        expect([
            attributionEnabled(null),
            attributionEnabled(
                docsConfigSupersetSchema.parse({
                    [CONFIG_EXTENSION_KEY]: { attribution: false },
                }),
            ),
        ]).toEqual([true, false])
    })
})

describe("footer attribution link", () => {
    it("renders the link even with no configured footer columns", () => {
        const html = renderToStaticMarkup(
            <DocsFooter links={[]} attributionHref={ATTRIBUTION_HREF} />,
        )
        expect(html).toMatch(
            new RegExp(
                `href="${ATTRIBUTION_HREF.replace(/[?]/g, "\\?")}"[^>]*>Built with Margin</a>`,
            ),
        )
    })

    it("renders no footer at all when attribution is off and no columns are configured", () => {
        expect(
            renderToStaticMarkup(
                <DocsFooter links={[]} attributionHref={null} />,
            ),
        ).toBe("")
    })

    it("carries the link in the luma footer bar", () => {
        const html = renderToStaticMarkup(
            <DocsFooter
                variant="luma"
                links={[]}
                logo={<span>Logo</span>}
                attributionHref={ATTRIBUTION_HREF}
            />,
        )
        expect(html).toContain("Built with Margin")
    })
})

describe.skipIf(!hasDocsDb)("attribution on the agent surfaces", () => {
    const seedSite = async (extension: Record<string, unknown>) => {
        const { compileDocs } = await import("../src/ingest/compile")
        const { persistDocsVersion } = await import("../src/ingest/persist")
        const { buildSearchCorpus } = await import("../src/ingest/assets")
        const siteId = randomUUID()
        const slug = `attribution-${siteId}`
        const result = await compileDocs([
            {
                path: "docs.json",
                kind: "text" as const,
                content: JSON.stringify({
                    name: "Attribution",
                    ...(Object.keys(extension).length
                        ? { [CONFIG_EXTENSION_KEY]: extension }
                        : {}),
                }),
            },
            {
                path: "index.mdx",
                kind: "text" as const,
                content: "---\ntitle: Home\n---\n\nWelcome.\n",
            },
            {
                path: "guide.mdx",
                kind: "text" as const,
                content: "---\ntitle: Guide\n---\n\nSet it up.\n",
            },
        ])
        if (!result.ok) throw new Error("attribution fixture failed to compile")
        const compiled = result
        await db.insert(schema.docsSite).values({
            id: siteId,
            slug,
            name: "Attribution",
            analyticsMode: "off",
            status: "active",
        })
        const persisted = await persistDocsVersion({
            siteId,
            commitSha: `attribution-${siteId}`,
            kind: "production",
            seq: 1,
            headCommittedAt: new Date(),
            pages: compiled.pages,
            metas: compiled.metas,
            openapiDocuments: compiled.openapiDocuments,
            skills: compiled.skills,
            assets: compiled.assets,
            config: compiled.config,
            diagnostics: compiled.diagnostics,
            navSource: compiled.navSource,
            themeTokens: compiled.themeTokens,
            themeCss: compiled.themeCss,
            fontCss: "",
            fontInputs: compiled.fontInputs,
            layoutPreset: compiled.layoutPreset,
            versionsManifest: compiled.versionsManifest,
            localesManifest: compiled.localesManifest,
            redirects: compiled.redirects,
            seo: compiled.seo,
            integrations: compiled.integrations,
            searchCorpus: buildSearchCorpus(compiled.pages).gzipped,
            searchCorpusUrl: null,
        })
        if (persisted.outcome !== "flipped")
            throw new Error(
                `attribution fixture not served: ${persisted.outcome}`,
            )
        return { siteId, hostname: siteHost(slug) }
    }

    let on: { siteId: string; hostname: string }
    let off: { siteId: string; hostname: string }

    beforeAll(async () => {
        on = await seedSite({})
        off = await seedSite({ attribution: false })
    }, 120_000)

    afterAll(async () => {
        await db
            .delete(schema.docsSite)
            .where(eq(schema.docsSite.id, on.siteId))
        await db
            .delete(schema.docsSite)
            .where(eq(schema.docsSite.id, off.siteId))
    })

    it("appends the line to every generated .md page unless attribution is off", async () => {
        const onBody = await (
            await getDocsMarkdown({
                request: requestFor(on.hostname, "/guide.md"),
                params: { _splat: "guide" },
            })
        ).text()
        expect(onBody.trimEnd().endsWith(ATTRIBUTION_MARKDOWN_LINE)).toBe(true)
        const offBody = await (
            await getDocsMarkdown({
                request: requestFor(off.hostname, "/guide.md"),
                params: { _splat: "guide" },
            })
        ).text()
        expect(offBody).not.toContain(ATTRIBUTION_MARKDOWN_LINE)
    })

    it("appends the line to llms.txt unless attribution is off", async () => {
        const onIndex = await (
            await llmsIndexResponse(requestFor(on.hostname, "/llms.txt"), [])
        ).text()
        expect(onIndex.trimEnd().endsWith(ATTRIBUTION_MARKDOWN_LINE)).toBe(true)
        const offIndex = await (
            await llmsIndexResponse(requestFor(off.hostname, "/llms.txt"), [])
        ).text()
        expect(offIndex).not.toContain(ATTRIBUTION_MARKDOWN_LINE)
    })

    it("appends the line to llms-full.txt unless attribution is off", async () => {
        const onFull = await (
            await llmsFullResponse(
                requestFor(on.hostname, "/llms-full.txt"),
                [],
            )
        ).text()
        expect(onFull.trimEnd().endsWith(ATTRIBUTION_MARKDOWN_LINE)).toBe(true)
        const offFull = await (
            await llmsFullResponse(
                requestFor(off.hostname, "/llms-full.txt"),
                [],
            )
        ).text()
        expect(offFull).not.toContain(ATTRIBUTION_MARKDOWN_LINE)
    })
})
