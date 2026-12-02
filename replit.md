# Shopify Page Builder App

## Overview

A drag-and-drop page builder for Shopify merchants to create dynamic product landing pages for advertising. It features a visual editor with reusable blocks, supports ad pixel tracking (Meta, Google, TikTok, Pinterest), and handles form submissions. The app aims to provide a powerful yet intuitive tool for merchants to enhance their marketing efforts and drive sales through highly customizable landing pages.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend
- **Framework**: React with TypeScript
- **Routing**: Wouter
- **State Management**: TanStack React Query for server state, local React state for UI
- **Styling**: Tailwind CSS with CSS variables
- **UI Components**: shadcn/ui (Radix UI primitives)
- **Drag and Drop**: dnd-kit
- **Build Tool**: Vite

### Backend
- **Runtime**: Node.js with Express
- **API Design**: RESTful endpoints
- **Database ORM**: Drizzle ORM v0.45.2 with PostgreSQL
- **Schema Validation**: Zod

### Shopify Integration
- **OAuth**: Dual token flow (offline for background, online for embedded app sessions) with auto-redirects and host preservation.
- **Security**: `validateShopMiddleware` for API protection (shop validation, HMAC, JWT verification).
- **App Bridge**: Integration for embedded app functionality (session tokens, authenticated fetch).
- **App Proxy**: Enables landing pages on Shopify store domains (`/tools/lp/{slug}`) with signature verification and server-side rendering.

### Core Features
- **Public Pages**: Published pages accessible via `/p/{slug}` with 5-minute caching and security headers.
- **Page Builder**: Visual editor with drag-and-drop, responsive preview, and block-level A/B testing.
- **Block Types**: Hero Banner, Product Grid, Text, Image, Button, Form, Phone, Chat, Container (flex row/column with auto-layout), Section (full-width wrapper with maxWidth).
- **Clone from Product**: One-click clone of any Shopify product into a fully editable draft landing page. Entry points: PagesList header "Clone from product" button, Editor toolbar button next to AIPromptBar. Picker uses live Admin GraphQL search via `GET /api/stores/:storeId/shopify/products?query=` (debounced; calls go through `authenticatedFetch`); detail by handle via `GET /api/stores/:storeId/shopify/products/:handle`. Server clone flow: `POST /api/pages/clone-from-product { storeId, productHandle }` → `server/lib/shopify-product-detail.ts` (live Admin GraphQL `productByHandle` at `2025-01` returning images, variants, metafields, related collection products, with a best-sellers fallback when no sibling-collection products exist) → `server/lib/clone-product-page.ts#buildPageFromProduct` produces a section+container hero (image-slider/image-block + title/price/short desc/product-block CTA), a full-description section, an accordion section sourced from `specifications`/`features`/`faq` metafields (falls back to markdown headings in description text), and a related-products grid. Bound blocks are tagged with `config.clonedRole` (`productTitle` | `productPrice` | `productDescriptionShort` | `productDescriptionFull` | `productImages` | `productAddToCart` | `relatedProducts`). Slug uniqueness loops with `-1`, `-2`, … suffixes. `pages.clonedFromProductHandle` + `pages.clonedAt` track origin. Re-sync via `POST /api/pages/:id/resync-product` patches only role-tagged fields (preserving editor edits to layout/non-bound blocks) using `resyncBlocksFromProduct`. PageSettings shows a "Cloned from /{handle} · last synced …" card with a "Re-sync product data" button when origin is set. Forward migration: `migrations/0003_hesitant_nitro.sql` adds the `cloned_from_product_handle` and `cloned_at` columns. All HTML passes through `sanitizeProductHtml`.
- **Nested Blocks**: `Block.children?: Block[]` enables container/section nesting. Tree helpers in `client/src/components/editor/blockTree.ts` (`findBlockById`, `findParentOf`, `insertBlockAt`, `removeBlockById`, `moveBlock`, `updateBlockById`, `isDescendantOf`) keep ordering reindexed and prevent moving a container into its own descendants. Server renderer (`server/lib/page-renderer.ts`) recursively renders containers/sections as flex divs, falling through transparently for legacy flat `blocks[]` pages.
- **Published-Page Interactions Runtime**: `server/lib/page-renderer.ts` injects three small IIFEs at the end of every rendered page: (1) on-click runtime reads `data-onclick-action` to perform link / link-new-tab / scroll / open-form, (2) visibility runtime reads `data-visibility-rules` (JSON) and toggles `display` based on URL params + `document.referrer`, and (3) A/B testing runtime reads `data-ab-block` / `data-ab-variant` / `data-ab-traffic`, picks one weighted variant per visitor, persists assignment in `localStorage` under a `pb_ab_variant_<pageId>_<blockId>` key (with `pb_visitor_id` for the visitor) — namespaced by page so the same block ID across different pages stays independent — and removes the non-selected variants. A one-time migration also honors any legacy `pb_ab_variant_block_<blockId>` value. Each AB-enabled block is rendered with all variants wrapped in `hidden` divs and revealed by the runtime; visibility wrappers render `display:none` initial to avoid FOUC.
- **Recursive DnD**: Editor uses dnd-kit with custom collision detection (`pointerWithin` over block sortables first, then `closestCenter` over blocks for inter-block whitespace, with the root canvas droppable as a final fallback). Each container block hosts its own SortableContext (vertical or horizontal based on `direction`) for its children. Drop intent is computed by zone in `onDragOver` from the real pointer Y vs the over rect: leaf blocks split top-half / bottom-half (before / after), container blocks split top 25% / middle 50% / bottom 25% (before / inside / after). A window pointermove listener active during drag tracks pointer Y; the keyboard sensor falls back to the dragged item's translated rect center. Indicators: 2px primary line for before/after, dashed primary outline on the block for inside, dashed outline on the canvas for inside-root.
- **Data Model**: Stores, Pages, Blocks, Form Submissions, Users.
- **Performance**: SQL aggregation, upsert for products, database indexing, caching, code splitting, memoization, DOMPurify sanitization for user HTML content. Response compression (gzip/brotli) via `compression` middleware. Static asset caching (1yr immutable for hashed `/assets`, no-cache for HTML). Vite manual chunk splitting for large vendor libs (Polaris, recharts, framer-motion, dnd-kit, react-hook-form, tanstack). Lazy-loaded editor sub-components (BlockSettings, PixelSettings, PageSettings, VersionHistory). Deferred sync scheduler startup (45s delay).
- **Security**: Store ownership validation, audit logging, typed request properties, pixel ID sanitization, preview route auth gating, ErrorBoundary for graceful error recovery.
- **Pagination**: Server-side pagination on pages list (`/api/pages/list`) and form submissions (`/api/pages/:id/submissions`) endpoints — responses are `{ data, total, limit, offset }`.

### Backend Architecture
- **Modular Routers**: API routes organized by domain (`admin`, `proxy`, `stores`, `products`, `pages`, `analytics`, `ab-tests`).
- **Orchestration**: `server/routes.ts` applies middleware and mounts routers.
- **Design Patterns**: Monorepo structure, shared schema (`/shared`), path aliases, component-based UI.

## External Dependencies

### Database
- **PostgreSQL**: Primary data store.
- **Drizzle ORM**: For schema management and queries.

### Third-Party Libraries
- **@dnd-kit**: Drag-and-drop functionality.
- **@tanstack/react-query**: Data fetching and caching.
- **Radix UI**: Accessible UI primitives.
- **react-icons**: Icon set.
- **date-fns**: Date utilities.
- **uuid**: Unique ID generation.

### Ad Platform Integrations
- Meta Pixel
- Google Ads / Tag Manager
- TikTok Pixel
- Pinterest Tag

### Shopify APIs
- **GraphQL Admin API**: For Shopify customer creation/updates (search, create, update with UTM tagging and consent management), product synchronization, and Shopify Files uploads (`stagedUploadsCreate` + `fileCreate`, polled until `MediaImage.image.url` resolves) used by the URL importer to copy referenced images into the merchant's store. See `server/lib/asset-uploader.ts`.
- **Storefront API**: Used for dynamic product loading on public pages.

### Communication Services
- **Twilio**: For call tracking integration (Dynamic Number Insertion, call logging, number management).

## Deployment & Operations

### Required Environment Variables
- `DATABASE_URL` — PostgreSQL connection string
- `SESSION_SECRET` — Secret for admin session cookies
- `ENCRYPTION_SALT` — (required in production) scrypt salt for PII encryption. Set it in Replit Secrets. Do not commit it.
- `HOST_URL` — (required in production) Public URL of the app (e.g., `https://app.example.com`); prevents localhost fallbacks in OAuth redirects

### Optional Environment Variables
- `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET` — Shopify OAuth (app disabled without these). `SHOPIFY_API_SECRET` is also the other input to PII key derivation. Leave it unchanged while a salt rotation is in progress.
- `ENCRYPTION_SALT_PREVIOUS` — previous PII salt. Set only during a rotation, then remove it.
- `SHOPIFY_APP_HANDLE` — Shopify admin redirect handle
- `SHOPIFY_SCOPES` — Comma-separated OAuth scopes
- `SHOPIFY_STORE_URL` — Default store URL for legacy single-tenant mode
- `SHOP` — Single-tenant shop enforcement
- `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` — Global Twilio fallback
- `DEV_TEST_SECRET` — Required to use test endpoints in development
- `NEON_SECRET` — Neon serverless driver connection (used in production instead of DATABASE_URL)
- `IMPORT_SCREENSHOT_PROVIDER` — Enables visual capture for the URL importer. Accepts `urlbox`, `browserless`, `microlink`, or `playwright`. When unset, the AI maps from HTML only.
  - `URLBOX_API_KEY` — required when provider is `urlbox`
  - `BROWSERLESS_TOKEN` — required when provider is `browserless`
  - `MICROLINK_API_KEY` — optional when provider is `microlink` (sent as `x-api-key`); the anonymous tier works for low traffic
  - `playwright` requires the `playwright` npm package to be installed

### Encryption salt rotation

`ENCRYPTION_SALT` is an input to the PII key. It belongs in Replit Secrets, not in `.replit` or any other committed file. The value that was committed is compromised. It remains in git history, in the pull request diff that deletes it, and in any fork or clone taken while the repository was public. Making the repository private does not remove those copies. A salt is not a secret by itself: reading ciphertext still requires `SHOPIFY_API_SECRET`. Leave that secret unchanged until `ENCRYPTION_SALT_PREVIOUS` is removed. Rotate the salt anyway so the published value is no longer in use. A history rewrite is not a substitute.

New writes use `ENCRYPTION_SALT` only. Reads try that salt, then `ENCRYPTION_SALT_PREVIOUS` only when the failure is a GCM authentication failure. Any other decrypt error stops the read. Leave `SHOPIFY_API_SECRET` unchanged until the rotation is finished and `ENCRYPTION_SALT_PREVIOUS` has been removed. Production refuses to start, and refuses to encrypt, when `ENCRYPTION_SALT` is missing.

Runbook, in order:

1. Set both secrets before deploy. Generate a new salt locally and do not commit it, paste it into chat, or put it in `.replit`: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. In the Replit Secrets UI, set `ENCRYPTION_SALT` to that new value and `ENCRYPTION_SALT_PREVIOUS` to the salt production is using today. Leave `SHOPIFY_API_SECRET` unchanged.
2. Merge and deploy this revision. The salt line is gone from `.replit`, so a deploy cannot write the old salt back.
3. Dry-run the rewrite as soon as that deploy is the running app. This only prints counts: `npm run rotate-encryption-salt`.
4. Apply it back to back with that deploy: `npm run rotate-encryption-salt -- --apply`. Do this only after this revision is live. Applying earlier, while the running app still encrypts and decrypts with the previous salt alone, makes those rows unreadable. The script walks one store at a time, in batches. It re-encrypts form PII fields (phone, email, and name fields) and `call_logs.from_number`. Values that already decrypt with the new salt are skipped. Legacy plaintext is encrypted. A row that fails with both salts is left unchanged, and only its row id is logged. The script is safe to re-run.
5. Verify. Run the dry-run again. Rows to write should be 0 and failed row ids should be none. Open a form submission and a call log in the app and confirm the values still show.
6. Remove `ENCRYPTION_SALT_PREVIOUS` from Replit Secrets and restart. Dry-run once more. Failed row ids should stay none. Reads now use only the new salt.

Shopify admin tokens and Twilio credentials are not encrypted with this salt. This rewrite does not touch them.

### Health Check
- `GET /health` — Returns `{ status, database, uptime, timestamp }`. Returns 503 if DB is unreachable.

### Graceful Shutdown
- On `SIGTERM` / `SIGINT`: stops sync scheduler, stops login-attempt prune timer, drains HTTP connections, closes DB pool, then exits. Forceful exit after 15 seconds.

### Background Tasks
- **Sync scheduler** (`server/lib/sync-scheduler.ts`): Checks every 5 minutes for stores needing product sync. Cleaned up on shutdown.
- **Login attempt pruner** (`server/admin-auth.ts`): Cleans stale rate-limit entries every 5 minutes. Cleaned up on shutdown.