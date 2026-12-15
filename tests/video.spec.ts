import { expect, type Page, test } from '@playwright/test'

/**
 * Videos in a running EtherPK Client, over its editor harness (`/dev/editor`), which starts every
 * extension a graph would. Nothing here reaches YouTube or Vimeo: their addresses are answered by
 * the test (`answerProviders`), so a test sees what the extension asked for and when.
 *
 * The extension runs in frames. Each video's card and caption are inside a frame of their own
 * (`card`), and the player is a frame EtherPK builds above that one (`player`), at a page of
 * EtherPK's that holds the provider's player.
 */

const ID = 'abcDEF12_-3'
const WATCH = `https://www.youtube.com/watch?v=${ID}`
const SHORT = `https://www.youtube.com/shorts/${ID}`
const VIMEO = 'https://vimeo.com/76979871'
const video = (link: string) => ['```video', link, '```'].join('\n')

/** What the extension draws of each video, inside the frame EtherPK gives it. With several videos, the first. */
const card = (page: Page) => page.frameLocator('[data-testid="document-editor"] iframe[data-surface="fence"][data-surface-of="video"]').first()
/** The frames the videos are drawn in, as the page holds them. */
const cardFrames = (page: Page) => page.locator('[data-testid="document-editor"] iframe[data-surface="fence"][data-surface-of="video"]')
/** The player EtherPK shows above a playing video, and the provider's own player inside it. */
const player = (page: Page) => page.getByTestId('document-editor').getByTestId('extension-fence-player')
const providerPlayer = (page: Page) => player(page).contentFrame().locator('iframe')

// A 1 by 1 pixel PNG, for every thumbnail.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

/** What the page asked of the providers, by address. */
async function answerProviders(page: Page): Promise<string[]> {
    const asked: string[] = []
    // A sandboxed frame asks with the origin `null`, so each answer says any origin may read it, as the providers' do.
    const cors = { 'access-control-allow-origin': '*' }
    await page.route('https://www.youtube.com/oembed**', (route) => {
        asked.push(route.request().url())
        return route.fulfill({ json: { title: 'A walk round the garden', thumbnail_url: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg` }, headers: cors })
    })
    await page.route('https://vimeo.com/api/oembed.json**', (route) => {
        asked.push(route.request().url())
        return route.fulfill({ json: { title: 'Planting beans', thumbnail_url: 'https://i.vimeocdn.com/video/1-d_640' }, headers: cors })
    })
    await page.route(/^https:\/\/(i\.ytimg\.com|i\.vimeocdn\.com)\//, (route) => {
        asked.push(route.request().url())
        return route.fulfill({ body: PIXEL, contentType: 'image/png' })
    })
    await page.route(/^https:\/\/(www\.youtube-nocookie\.com|player\.vimeo\.com)\//, (route) => {
        asked.push(route.request().url())
        return route.fulfill({ body: '<!doctype html><title>Player</title><p>Playing</p>', contentType: 'text/html' })
    })
    return asked
}

async function openEditor(page: Page) {
    await page.goto('/dev/editor')
    await expect(page.getByTestId('document-editor').locator('.cm-editor')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('editor-index-ready')).toBeVisible({ timeout: 30_000 })
}

async function setDoc(page: Page, text: string) {
    await page.evaluate((value) => (window as unknown as { __setDoc(text: string): void }).__setDoc(value), text)
    await expect.poll(() => getDoc(page)).toBe(text)
}

function getDoc(page: Page): Promise<string> {
    return page.evaluate(() => (window as unknown as { __getDoc(): string }).__getDoc())
}

async function caretAt(page: Page, position: number) {
    await page.getByTestId('document-editor').locator('.cm-content').click()
    await page.evaluate((at) => (window as unknown as { __setCaret(at: number): void }).__setCaret(at), position)
}

async function paste(page: Page, text: string) {
    await page.getByTestId('document-editor').locator('.cm-content').evaluate((element, value) => {
        const data = new DataTransfer()
        data.setData('text/plain', value)
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, text)
}

test.describe('a video in a document', () => {
    let asked: string[]

    test.beforeEach(async ({ page }) => {
        asked = await answerProviders(page)
        await openEditor(page)
    })

    test('a YouTube link pasted on an empty line becomes a video, and Mod+Z gives back the link', async ({ page }) => {
        await setDoc(page, 'Garden\n\nAfter')
        await caretAt(page, 'Garden\n'.length)
        await paste(page, WATCH)
        // The caret waits on a line of its own under the video.
        await expect.poll(() => getDoc(page)).toBe(['Garden', video(WATCH), '', 'After'].join('\n'))
        await expect(card(page).getByTestId('video-play')).toBeVisible()

        await page.keyboard.press('Control+z')
        await expect.poll(() => getDoc(page)).toBe(`Garden\n${WATCH}\nAfter`)
        await expect(cardFrames(page)).toHaveCount(0)
    })

    test('a link to a page of YouTube that is not a video stays a link', async ({ page }) => {
        const channel = 'https://www.youtube.com/channel/garden'
        await setDoc(page, 'Garden\n\nAfter')
        await caretAt(page, 'Garden\n'.length)
        await paste(page, channel)
        await expect.poll(() => getDoc(page)).toContain(channel)
        expect(await getDoc(page)).not.toContain('```video')
    })

    test("is a card with the video's title and picture, which plays only when pressed", async ({ page }) => {
        await setDoc(page, ['Garden', video(WATCH), 'After'].join('\n'))
        const play = card(page).getByTestId('video-play')
        await expect(play).toHaveAccessibleName('Play "A walk round the garden" on YouTube')
        await expect(card(page).getByRole('link', { name: 'Open on YouTube' })).toHaveAttribute('href', WATCH)
        expect(asked.some((url) => url.startsWith('https://www.youtube-nocookie.com/'))).toBe(false)
        await expect(player(page)).toHaveCount(0)

        await play.click()
        await expect(player(page)).toHaveAttribute('title', 'A walk round the garden (YouTube)')
        await expect(providerPlayer(page)).toHaveAttribute('src', `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1`)
        await expect.poll(() => asked.some((url) => url.startsWith(`https://www.youtube-nocookie.com/embed/${ID}`))).toBe(true)
        // The player is where the picture was, and the caption stays under it: the block is as tall as before.
        await expect(play).toBeHidden()
        await expect(card(page).getByRole('link', { name: 'Open on YouTube' })).toBeVisible()
        // Measured once it has settled: the block is sized again when it learns the column's width.
        await expect
            .poll(async () => {
                const [playing, caption, room] = await Promise.all([player(page).boundingBox(), cardFrames(page).first().boundingBox(), page.locator('[data-interactive-fence="video"]').boundingBox()])
                if (!playing || !caption || !room) return 'not drawn'
                // The player, then the caption straight under it, and together as tall as a 16:9 picture and its caption row.
                const picture = (playing.width * 9) / 16
                return Math.abs(caption.y - (playing.y + playing.height)) <= 1 && Math.abs(playing.height - picture) <= 1 && Math.abs(caption.height - 40) <= 1 && playing.height + caption.height <= room.height + 1
            })
            .toBe(true)
    })

    test('Open on YouTube opens the video’s page in a new tab', async ({ page, context }) => {
        await context.route('https://www.youtube.com/watch**', (route) => route.fulfill({ body: '<!doctype html><title>Watch</title><p>Watch</p>', contentType: 'text/html' }))
        await setDoc(page, ['Garden', video(WATCH), 'After'].join('\n'))
        const opening = context.waitForEvent('page')
        await card(page).getByRole('link', { name: 'Open on YouTube' }).click()
        const tab = await opening
        await expect(tab).toHaveURL(WATCH)
        await tab.close()
    })

    test('a Vimeo video plays from player.vimeo.com', async ({ page }) => {
        await setDoc(page, ['Garden', video(VIMEO), 'After'].join('\n'))
        await expect(card(page).getByTestId('video-play')).toHaveAccessibleName('Play "Planting beans" on Vimeo')
        await card(page).getByTestId('video-play').click()
        await expect(providerPlayer(page)).toHaveAttribute('src', /^https:\/\/player\.vimeo\.com\/video\/76979871\?/)
    })

    test('a Vimeo video that starts part way plays from there', async ({ page }) => {
        await setDoc(page, ['Garden', video(`${VIMEO}#t=1m30s`), 'After'].join('\n'))
        await card(page).getByTestId('video-play').click()
        await expect(providerPlayer(page)).toHaveAttribute('src', /^https:\/\/player\.vimeo\.com\/video\/76979871\?.*#t=90s$/)
    })

    test('a Short is drawn upright', async ({ page }) => {
        await setDoc(page, ['Garden', video(SHORT), 'After'].join('\n'))
        await expect(card(page).getByRole('link', { name: 'Open the Short on YouTube' })).toHaveAttribute('href', SHORT)
        // Measured once it has settled: the editor sizes the block again when it learns the column's width.
        await expect
            .poll(async () => {
                const box = await card(page).getByTestId('video-play').boundingBox()
                return box ? box.height / box.width : 0
            })
            .toBeGreaterThan(1.5)
    })

    test('a block whose link is not a video says so, and Edit link shows its text', async ({ page }) => {
        await setDoc(page, ['Garden', video('https://example.com/garden'), 'After'].join('\n'))
        await expect(card(page).getByText("This isn't a link to a YouTube or Vimeo video.")).toBeVisible()
        await card(page).getByRole('button', { name: 'Edit link' }).click()
        await expect(page.locator('.cm-line', { hasText: 'https://example.com/garden' })).toBeVisible()
    })

    test('the caption sits close under the video: its page, Edit link and Delete in one row', async ({ page }) => {
        await setDoc(page, ['Garden', video(WATCH), 'After'].join('\n'))
        const open = card(page).getByRole('link', { name: 'Open on YouTube' })
        const edit = card(page).getByTestId('video-edit-link')
        const remove = card(page).getByTestId('video-delete')
        await expect(remove).toBeVisible()
        // One row, left to right, each a short step from the last. Measured once it has settled: a card
        // is sized again when it learns the column's width.
        await expect
            .poll(async () => {
                const [a, b, c] = await Promise.all([open.boundingBox(), edit.boundingBox(), remove.boundingBox()])
                if (!a || !b || !c) return 'not drawn'
                const middle = (box: { y: number; height: number }) => box.y + box.height / 2
                return Math.abs(middle(a) - middle(b)) < 4 && Math.abs(middle(b) - middle(c)) < 4 && b.x - (a.x + a.width) < 24 && c.x - (b.x + b.width) < 24 && b.x > a.x && c.x > b.x
            })
            .toBe(true)
    })

    test('Edit link shows the link as text in the editor', async ({ page }) => {
        await setDoc(page, ['Garden', video(WATCH), 'After'].join('\n'))
        await card(page).getByTestId('video-edit-link').click()
        await expect(page.locator('.cm-line', { hasText: WATCH })).toBeVisible()
        await expect(cardFrames(page)).toHaveCount(0)
    })

    test('Delete removes the video at once, says how to undo it, and Mod+Z brings it back', async ({ page }) => {
        // The harness writes the Client's notices to the console rather than drawing them.
        const notices: string[] = []
        page.on('console', (message) => notices.push(message.text()))
        await setDoc(page, ['Garden', video(WATCH), 'After'].join('\n'))
        await card(page).getByTestId('video-delete').click()
        await expect.poll(() => getDoc(page)).toBe('Garden\nAfter')
        await expect.poll(() => notices).toContain('Video deleted. Press Ctrl+Z (Cmd+Z on a Mac) in the document to bring it back.')

        await page.getByTestId('document-editor').locator('.cm-content').focus()
        await page.keyboard.press('Control+z')
        await expect.poll(() => getDoc(page)).toBe(['Garden', video(WATCH), 'After'].join('\n'))
        await expect(card(page).getByTestId('video-play')).toBeVisible()
    })

    test('/video asks for a link, says when it is not a video, and puts the video at the caret', async ({ page }) => {
        await setDoc(page, 'Garden\n\nAfter')
        await caretAt(page, 'Garden\n'.length)
        await page.keyboard.type('/video')
        await expect(page.getByRole('option', { name: /^Video/ })).toHaveAttribute('aria-selected', 'true')
        await page.keyboard.press('Enter')

        const field = page.getByRole('textbox', { name: 'YouTube or Vimeo link' })
        await expect(field).toBeFocused()
        await field.fill('https://example.com/garden')
        await page.keyboard.press('Enter')
        await expect(page.getByText('Paste a link to one YouTube or Vimeo video.')).toBeVisible()
        await field.fill(VIMEO)
        await page.keyboard.press('Enter')

        await expect.poll(() => getDoc(page)).toBe(['Garden', video(VIMEO), '', 'After'].join('\n'))
        // The keyboard is in the video's frame, on its play button.
        await expect(cardFrames(page).first()).toBeFocused()
        await expect(card(page).getByTestId('video-play')).toBeFocused()
    })
})

test('on a narrow screen a video is as wide as the column, never wider, and /video is offered', async ({ page }) => {
    await answerProviders(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await openEditor(page)
    await setDoc(page, ['Garden', video(WATCH), '', 'After'].join('\n'))
    await expect(card(page).getByTestId('video-play')).toBeVisible()
    // The harness page is wider than a phone (it is a desktop tool), so the card is measured against
    // the editor's column rather than the screen.
    const column = (await page.getByTestId('document-editor').locator('.cm-content').boundingBox())!
    const picture = (await card(page).getByTestId('video-play').boundingBox())!
    expect(picture.x + picture.width).toBeLessThanOrEqual(column.x + column.width)
    expect(picture.width).toBeGreaterThan(column.width * 0.8)

    await caretAt(page, ['Garden', video(WATCH), ''].join('\n').length)
    await page.keyboard.type('/video')
    await expect(page.getByRole('option', { name: /^Video/ })).toBeVisible()
})

// Every frame EtherPK starts runs the extension afresh, with nothing it measured before. A widget that
// first gave a height from a guessed width, and then the height of the column it measured, changed its
// height twice: EtherPK drew the block again at each change, which loads its frame again, and the new
// frame guessed again. In a column narrower than the guess the frame loaded over and over, and EtherPK
// stopped it with "Its frame kept loading again".
test('in a column narrower than a first guess, a video settles on its height and its frame stops loading', async ({ page }) => {
    await answerProviders(page)
    await page.setViewportSize({ width: 1280, height: 860 })
    let loads = 0
    page.on('framenavigated', (frame) => {
        if (frame.parentFrame() === page.mainFrame() && frame.url().includes('/__etherpk-extension/video/')) loads++
    })
    // The demo's journal, with both sidebars open, is narrower than the first guess. A video goes in a
    // new block of it, as a person puts one there.
    await page.goto('/demo')
    await expect(page.getByTestId('workspace-layout')).toBeAttached({ timeout: 60_000 })
    await page.getByRole('button', { name: 'New block' }).first().click()
    await page.keyboard.type('/video')
    await expect(page.getByRole('option', { name: /^Video/ })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.getByTestId('extension-prompt-input').fill(WATCH)
    await page.getByTestId('extension-prompt-submit').click()
    await expect(card(page).getByTestId('video-play')).toBeVisible()
    await page.waitForTimeout(3000)
    await expect(page.getByText('kept loading again')).toHaveCount(0)
    // The extension's own frame, the video's first load, and at most one more when its measured height
    // replaces EtherPK's first guess.
    expect(loads).toBeLessThanOrEqual(3)
})

// Two videos at different depths of an outline sit in columns of different widths. Each is as tall as
// its own picture and caption, and stays that tall: when both took their height from one shared width,
// each measured its own column, wrote it over the other's and asked again, and the two swapped heights
// every frame, shaking everything beneath them.
test('videos in columns of different widths each keep their own height, frame after frame', async ({ page }) => {
    await answerProviders(page)
    await page.setViewportSize({ width: 411, height: 760 })
    await openEditor(page)
    await setDoc(page, ['- Garden', '  ```video', `  ${WATCH}`, '  ```', '- Beds', '  - Rows', '    - Seeds', '      ```video', `      ${VIMEO}`, '      ```', '- After'].join('\n'))
    await expect(cardFrames(page)).toHaveCount(2)
    for (const frame of await cardFrames(page).all()) await expect(frame.contentFrame().getByTestId('video-play')).toBeVisible()
    /** How tall each video's picture and caption are drawn, measured inside its frame. */
    const drawn = () =>
        Promise.all(
            page
                .frames()
                .filter((frame) => frame.parentFrame() === page.mainFrame())
                .map((frame) =>
                    frame
                        .evaluate(() => {
                            const picture = document.querySelector<HTMLElement>('.video-frame')
                            const caption = document.querySelector<HTMLElement>('.video-caption')
                            return picture && caption ? Math.round(picture.getBoundingClientRect().height + caption.getBoundingClientRect().height) : null
                        })
                        .catch(() => null),
                ),
        ).then((all) => all.filter((height): height is number => height !== null))
    const heights = async () => {
        // The room EtherPK keeps for each video, over 30 frames of the page.
        const rooms = await page.evaluate(async () => {
            const hosts = [...document.querySelectorAll<HTMLElement>('[data-interactive-fence="video"]')]
            const frames: { host: number; width: number }[][] = []
            for (let i = 0; i < 30; i++) {
                await new Promise((resolve) => requestAnimationFrame(resolve))
                frames.push(
                    hosts.map((host) => {
                        // The host's content box: the room the Client keeps for the video, inside its padding.
                        const style = getComputedStyle(host)
                        const px = (value: string) => parseFloat(value) || 0
                        return {
                            host: Math.round(host.clientHeight - px(style.paddingTop) - px(style.paddingBottom)),
                            width: Math.round(host.clientWidth - px(style.paddingLeft) - px(style.paddingRight)),
                        }
                    }),
                )
            }
            return frames
        })
        const pictures = await drawn()
        return rooms.map((frame) => frame.map((room, index) => ({ ...room, drawn: pictures[index] })))
    }
    await expect.poll(async () => new Set((await heights()).map((frame) => JSON.stringify(frame))).size, { message: 'distinct layouts over 30 frames' }).toBe(1)
    const [frame] = await heights()
    expect(frame[0].width - frame[1].width, 'the nested video sits in a narrower column').toBeGreaterThan(8)
    for (const video of frame) expect(Math.abs(video.host - video.drawn), 'the room kept for a video is its picture and caption').toBeLessThanOrEqual(1)
})

/** A graph in the browser's private storage, opened at `concept`. */
async function openGraph(page: Page, id: string, pages: Record<string, string>, concept: string) {
    await page.goto('/dev/filesystem')
    await page.evaluate(
        async ({ id, pages }) => {
            const root = await navigator.storage.getDirectory()
            await root.removeEntry(`graph-${id}`, { recursive: true }).catch(() => {})
            const graph = await root.getDirectoryHandle(`graph-${id}`, { create: true })
            for (const sub of ['journals', 'pages', 'assets', 'etherpk']) await graph.getDirectoryHandle(sub, { create: true })
            const folder = await graph.getDirectoryHandle('pages')
            for (const [name, text] of Object.entries(pages)) {
                const writable = await (await folder.getFileHandle(`${name}.md`, { create: true })).createWritable()
                await writable.write(text)
                await writable.close()
            }
        },
        { id, pages },
    )
    await openDocument(page, id, concept)
}

async function openDocument(page: Page, id: string, concept: string) {
    await page.goto(`/g/${id}/d/${encodeURIComponent(concept)}?fs=opfs&autosaveMs=150`)
    await expect(page.locator(`[data-doc-target="${concept}"] .cm-content`)).toBeVisible({ timeout: 30_000 })
}

test.describe("a video in a document's backlinks", () => {
    // A video under a bullet that names Kitchen, so Kitchen's backlinks quote it.
    const PAGES = { Kitchen: 'The kitchen garden.\n', Walks: ['- [[Kitchen]] the walk we filmed', '  ```video', `  ${WATCH}`, '  ```', ''].join('\n'), Notes: 'Nothing here.\n' }

    test("is a link to the video's page with its title and picture, opening in a new tab", async ({ page }) => {
        await answerProviders(page)
        await openGraph(page, 'video-backlinks', PAGES, 'Kitchen')
        const backlinks = page.locator('[data-doc-target="Kitchen"]').getByTestId('document-backlinks')
        const link = backlinks.getByTestId('reference-fence-link')
        await expect(link).toBeVisible({ timeout: 30_000 })
        await expect(link).toHaveText('A walk round the garden (YouTube)')
        await expect(link).toHaveAttribute('href', WATCH)
        await expect(link).toHaveAttribute('target', '_blank')
        await expect(link.getByRole('img', { name: 'A walk round the garden' })).toHaveAttribute('src', `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`)
        await expect(backlinks.getByTestId('reference-code')).toHaveCount(0)
    })

    test('turning Show video thumbnails off takes the picture and title away from backlinks already showing', async ({ page }) => {
        await answerProviders(page)
        await openGraph(page, 'video-backlinks-live', PAGES, 'Kitchen')
        const link = page.locator('[data-doc-target="Kitchen"]').getByTestId('document-backlinks').getByTestId('reference-fence-link')
        await expect(link.getByRole('img')).toBeVisible({ timeout: 30_000 })
        await page.getByTestId('activity-settings').click()
        await page.getByTestId('settings-area-extensions').click()
        const row = page.locator('[data-testid="extension-row"][data-extension="video"]')
        await row.getByTestId('extension-settings').locator('summary').click()
        await row.locator('[data-testid="extension-setting"][data-setting="thumbnails"]').getByTestId('extension-setting-switch').uncheck()
        await page.keyboard.press('Escape')
        await expect(link).toHaveText('Watch on YouTube', { timeout: 10_000 })
        await expect(link.getByRole('img')).toHaveCount(0)
    })

    test('with Show video thumbnails off, is the link alone, and asks nothing of YouTube', async ({ page }) => {
        const asked = await answerProviders(page)
        await openGraph(page, 'video-backlinks-plain', PAGES, 'Notes')
        await page.getByTestId('activity-settings').click()
        await page.getByTestId('settings-area-extensions').click()
        const row = page.locator('[data-testid="extension-row"][data-extension="video"]')
        await row.getByTestId('extension-settings').locator('summary').click()
        const thumbnails = row.locator('[data-testid="extension-setting"][data-setting="thumbnails"]').getByTestId('extension-setting-switch')
        await thumbnails.uncheck()
        await expect(thumbnails).not.toBeChecked()

        await openDocument(page, 'video-backlinks-plain', 'Kitchen')
        const link = page.locator('[data-doc-target="Kitchen"]').getByTestId('document-backlinks').getByTestId('reference-fence-link')
        await expect(link).toBeVisible({ timeout: 30_000 })
        await expect(link).toHaveText('Watch on YouTube')
        await expect(link).toHaveAttribute('href', WATCH)
        await expect(link.getByRole('img')).toHaveCount(0)
        expect(asked).toEqual([])
    })
})
