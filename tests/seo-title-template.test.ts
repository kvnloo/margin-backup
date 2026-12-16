import { describe, expect, it } from "vitest"
import { buildPageSeo } from "@/lib/seo"

// buildPageSeo reads a small slice of the docs context and page. JSON.parse
// yields an untyped value, so the slice below stands in for the full shapes
// without a type assertion.
function seoTitle(titleTemplate: string, pageTitle: string, siteName: string) {
    const ctx = JSON.parse(
        JSON.stringify({
            seo: { trailingSlash: false, titleTemplate },
            identity: { name: siteName },
            localesManifest: [],
        }),
    )
    const page = Object.assign(JSON.parse("{}"), {
        url: "/guide",
        slugs: ["guide"],
        data: {
            pageTitle,
            frontmatter: {},
            lastModified: new Date(0),
            publishedAt: new Date(0),
        },
    })
    const source = Object.assign(JSON.parse("{}"), {
        getPageTree: () => ({ name: "", children: [] }),
    })
    return buildPageSeo({
        siteUrl: "https://docs.test.invalid",
        ctx,
        source,
        page,
        imageUrl: "https://docs.test.invalid/og",
        apiReference: false,
    }).title
}

describe("buildPageSeo title template", () => {
    it("substitutes both placeholders", () => {
        expect(seoTitle("{page} | {site}", "Guide", "Acme")).toBe(
            "Guide | Acme",
        )
    })

    it.each(["$&", "$$", "$'", "$`", "$1"])(
        "treats %s in the page title and site name literally",
        (token) => {
            expect(
                seoTitle("{page} | {site}", `A ${token} B`, `S ${token} T`),
            ).toBe(`A ${token} B | S ${token} T`)
        },
    )

    it("does not expand a {site} token that appears inside the page title", () => {
        expect(
            seoTitle("{page} | {site}", "Configure {site} template", "Acme"),
        ).toBe("Configure {site} template | Acme")
    })

    it("does not expand a {page} token that appears inside the site name", () => {
        expect(seoTitle("{site} - {page}", "Guide", "{page} Co")).toBe(
            "{page} Co - Guide",
        )
    })
})
