# Dealer sources

Non-eBay dealers only, as of 2027-01-01. eBay stays on the official Browse API and is not listed here.

Every adapter calls `scraper/http.py` `fetch()`. That sends `User-Agent: UsedGlassBot/0.2 (+https://usedglass.ca/about/#bots)`, waits at least 2 seconds between requests to the same host, and waits 10 seconds for Camtec. It checks robots.txt unless a caller passes `check_robots=False`. Authenticated eBay API calls keep that exception. TLS certificate verification stays on for every request.

Paused dealers stay in `PAUSED_DEALERS` in `scraper/dealers.py`. The daily run still lists them so `data/meta.json` records a status that starts with `paused` and a count of 0. The adapter is not called, the skip is not written to `errors`, and yesterday's rows for that dealer are not kept. Names, cities, and sites stay in `DEALERS` so older records still resolve. A plain link to the dealer's home page may remain. Delete that dealer's line from `PAUSED_DEALERS` to fetch it again.

McBain Camera is paused because the site was unavailable on 2027-01-01. Before resuming, recheck https://www.mcbaincamera.com/robots.txt and https://www.mcbaincamera.com/terms.php. Its server omits the Sectigo intermediate certificate. Do not disable TLS verification to work around that.

| id | name | site | method | robots checked | rate | status (2027-01-01) |
|---|---|---|---|---|---|---|
| thecamerastore | The Camera Store | https://thecamerastore.com | Shopify JSON, collection `pre-owned` | yes | ≥2 s | active |
| mcbain | McBain Camera | https://www.mcbaincamera.com | HTML POST, `products.php?product_type=Used Equipment` (adapter kept) | yes, not called while paused | ≥2 s | paused (site unavailable) |
| beauphoto | Beau Photo | https://www.beauphoto.com | WooCommerce Store API, category `1919` | yes | ≥2 s | active |
| downtowncamera | Downtown Camera | https://downtowncamera.com | Google Sheet CSV export (adapter kept) | yes, not called while paused | ≥2 s | paused (permission pending) |
| gosselin | Gosselin Photo | https://gosselinphoto.ca | Shopify JSON, collection `equipement-photo-video-usages` (adapter kept) | yes, not called while paused | ≥2 s | paused (permission pending) |
| camtec | Camtec Photo | https://www.camtecphoto.com | HTML, `/en/collections/pre-owned?per-page=all` | yes | 10 s | active |
| plotcamera | Plot Camera | https://www.plotcamera.com | Shopify JSON, collection `all` (adapter kept) | yes, not called while paused | ≥2 s | paused (source paused) |
| cameratraders | Camera Traders | https://www.camera-traders.com | Shopify JSON, collection `used-equipment` (adapter kept) | yes, not called while paused | ≥2 s | paused (source paused) |
| maplecamera | Maple Camera Co. | https://maplecameraco.com | Shopify JSON, collection `all` (adapter kept) | yes, not called while paused | ≥2 s | paused (source paused) |
| cameratrading | Camera Trading Company | https://cameratradingcompany.com | Shopify JSON, `/products.json`, used and consignment only (adapter kept) | yes, not called while paused | ≥2 s | paused (permission pending) |
| cameracanada | Camera Canada | https://www.cameracanada.com | HTML, ASP.NET catalogue, subcats 267 (used) and 265 (open box) | yes | ≥2 s | active; paging stops when a page adds no new product IDs |

Continuing dealers publish the dealer name, a direct link to the original listing, and the last successful fetch date. Dealer-hosted photos are not published. Dealer descriptions are not sent to automated blog or newsletter writing.

A monthly GitHub Actions check fetches only each dealer's `robots.txt` and terms page, plus the Canon, Fujifilm, and Nikon promo pages listed in `scraper/rebates.py` and those hosts' `robots.txt`. robots.txt copies live in `docs/source-snapshots/`. Terms pages are not stored: `docs/source-snapshots/index.json` keeps the URL, fetch date, HTTP status, and a SHA-256 of normalized visible text. When a terms hash changes, the workflow opens an issue with the URL and the previous fetch date, without quoting the page. Those manufacturer promo pages need their own review before use in new automated posts. Rebate fetching itself is unchanged.

If a dealer's listing count falls more than 25% versus 14 days earlier, the daily run records a warning. Do not resume Gosselin to investigate a count drop.

Retained listings from a failed fetch stay only while the last successful fetch is within 3 days. The site always shows that last successful fetch date.

## Source pages

Checked by reading the store's own public pages on 2027-01-01 where the site was reachable. Status below is about source availability and whether a fetch is running, not a legal conclusion.

- **plotcamera: paused.** Home page https://www.plotcamera.com. Terms page: https://www.plotcamera.com/policies/terms-of-service
- **cameratraders: paused.** Home page https://www.camera-traders.com. Terms page: https://www.camera-traders.com/policies/terms-of-service
- **maplecamera: paused.** Home page https://maplecameraco.com. Terms page: https://maplecameraco.com/policies/terms-of-service
- **thecamerastore: active.** Terms page: https://thecamerastore.com/policies/terms-of-service
- **mcbain: paused (site unavailable).** Recheck https://www.mcbaincamera.com/robots.txt and https://www.mcbaincamera.com/terms.php before resuming.
- **beauphoto: active.** Terms page: https://www.beauphoto.com/terms-and-conditions/
- **downtowncamera: paused (permission pending).** Terms page: https://downtowncamera.com/terms-conditions. The used list is the public sheet linked from https://downtowncamera.com/used-equipment
- **gosselin: paused (permission pending).** Terms page: https://gosselinphoto.ca/policies/terms-of-service
- **camtec: active.** No website-use terms page found. Monthly check uses https://www.camtecphoto.com/en/privacy-policy
- **cameratrading: paused (permission pending).** Terms page: https://cameratradingcompany.com/pages/terms-of-use
- **cameracanada: active.** Terms page: https://www.cameracanada.com/legal.aspx

## Manufacturer promo pages

`scraper/rebates.py` still reads these pages. They are on the monthly robots and terms check. Review each page on its own before using it in new automated posts.

- Canon: https://www.canoncreatorlab.ca/offers/
- Fujifilm: https://www.fujifilm-x.com/en-ca/promotions/
- Nikon: https://en.nikon.ca/content/rebate-program

## API, feed, and agent paths

Nothing below is wired into the scraper. Paused adapters are not called, including any agent endpoint on those stores.

### Shopify (`thecamerastore`, `gosselin`, `plotcamera`, `cameratraders`, `maplecamera`, `cameratrading`)

The adapter reads the public storefront catalogue: `/products.json` or `/collections/{handle}/products.json`. That is not the Shopify Partner API and not the Admin API. Partner API access does not include another merchant's catalogue. Admin `read_products` needs an app the merchant installs and a token they share. No such app or token was found.

Each of these six stores publishes Shopify's shopping-agent surface:

- `https://{host}/agents.md`: agent instructions
- `https://{host}/.well-known/ucp`: Universal Commerce Protocol profile
- `https://{host}/api/ucp/mcp`: MCP endpoint for that profile

`agents.md` describes product search, carts, and buyer-authorized checkout through UCP/MCP or the browser WebMCP tools, plus the Shop skill for a shopper's own Shop account. It also allows reading public HTML via the sitemap and `/products/{handle}`. It is a per-buyer shopping interface, not a bulk used-price feed, and the daily run does not call it. Platform docs: [Shopify agents](https://shopify.dev/docs/agents). No other product feed was found.

### Beau Photo (WooCommerce)

The adapter uses the public Store API, which does not take keys: `https://www.beauphoto.com/wp-json/wc/store/v1/products`. The authenticated catalogue API is WooCommerce REST (`/wp-json/wc/v3/products`) with a consumer key and secret the store would have to issue. None is published. `https://www.beauphoto.com/agents.md` and `/.well-known/ucp` returned 404. No agent path found.

### Downtown Camera

The store links a public Google Sheet from https://downtowncamera.com/used-equipment (`/spreadsheets/d/1XQx3uaeR_puoGsZn1MZtmdp4uBaZwDjUMf1vzLMlGmo/edit?usp=sharing`). The adapter is kept and is not called while the dealer is paused. The Google Sheets API would be the same spreadsheet behind a Google credential; no other feed was found. The site footer says "Powered by dakis". No public Dakis product API was found. `https://downtowncamera.com/agents.md` returned 404.

### McBain, Camtec, Camera Canada

Custom HTML catalogues (PHP, Camtec's own collection page, ASP.NET). No `agents.md`, public REST catalogue, or product feed was found for https://www.mcbaincamera.com, https://www.camtecphoto.com, or https://www.cameracanada.com (`agents.md` returned 404 on each).
