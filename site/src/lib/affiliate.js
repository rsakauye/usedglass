// Affiliate link helpers. Amazon.ca Associates tracking ID comes from the non-secret
// repo variable AMAZON_TAG (passed to the build as PUBLIC_AMAZON_TAG); defaults to usedglass-20.
export const AMAZON_TAG = ((import.meta.env && import.meta.env.PUBLIC_AMAZON_TAG) || 'usedglass-20').trim();

// rel value for every paid/affiliate link (Google + FTC/Competition Bureau friendly).
export const SPONSORED_REL = 'sponsored nofollow noopener';

export const AMAZON_DISCLOSURE = 'As an Amazon Associate I earn from qualifying purchases.';

const isAmazonCa = (host) => /(^|\.)amazon\.ca$/i.test(host);

// Ensure any amazon.ca URL carries our tag (replaces an existing tag). Other URLs pass through untouched.
export function withAmazonTag(url) {
  try {
    const x = new URL(url);
    if (!isAmazonCa(x.hostname) || !AMAZON_TAG) return url;
    x.searchParams.set('tag', AMAZON_TAG);
    return x.toString();
  } catch {
    return url;
  }
}

// Amazon.ca search URL for a gear model, e.g. "Sony FE 85mm f/1.8 (Sony E)" -> ?k=Sony+FE+85mm+f%2F1.8+Sony+E
export function amazonSearchUrl(query) {
  const q = String(query || '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  return withAmazonTag(`https://www.amazon.ca/s?k=${encodeURIComponent(q)}`);
}

// eBay Partner Network links. The scraper adds the campaign parameters (campid, mkcid, mkevt)
// to eBay.ca listing URLs. eBay.com "eBay US seller" links from the currency watch carry none
// of them, so they are not affiliate links and get no label.
export const EBAY_AFFILIATE_LABEL = 'Ad · eBay affiliate';
export const EBAY_PAGE_NOTE = 'Some links on this page are eBay affiliate links. If you buy through them, UsedGlass earns a commission at no extra cost to you.';
export const EBAY_HOW_IT_WORKS = 'How this works';
export const EBAY_PRIVACY_HASH = 'ebay-affiliates';
export const EBAY_PRIVACY_HREF = '/privacy/#' + EBAY_PRIVACY_HASH;

const EBAY_HOST = /(^|\.)ebay\.(ca|com|co\.uk|de|fr|it|es|com\.au)$/i;
const EBAY_TRACKING = ['campid', 'mkcid', 'mkevt'];

// True when url points at eBay and carries eBay Partner Network tracking parameters.
export function isEbayAffiliateUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const x = new URL(url, 'https://usedglass.ca/');
    if (!EBAY_HOST.test(x.hostname)) return false;
    return EBAY_TRACKING.some((k) => {
      const v = x.searchParams.get(k);
      return v != null && v !== '' && v !== '0';
    });
  } catch {
    return false;
  }
}

// True when any item in a list (objects with a url field, or plain URL strings) is an eBay affiliate link.
export function hasEbayAffiliate(items) {
  return (items || []).some((it) => isEbayAffiliateUrl(typeof it === 'string' ? it : it && (it.url || it.listing_url)));
}

// HTML for client-rendered lists (home search, adapter checker, My kit). Keep in sync with
// components/EbayAffiliateNote.astro. The label text has no characters that need HTML escaping.
export function ebayNoteHtml(url) {
  return isEbayAffiliateUrl(url) ? ' <span class="ebay-affiliate-note">' + EBAY_AFFILIATE_LABEL + '</span>' : '';
}
export function ebayPageNoteHtml(items, privacyHref = EBAY_PRIVACY_HREF) {
  if (!hasEbayAffiliate(items)) return '';
  const href = String(privacyHref || EBAY_PRIVACY_HREF).replace(/"/g, '');
  return '<p class="ebay-affiliate-page">' + EBAY_PAGE_NOTE + ' <a href="' + href + '">' + EBAY_HOW_IT_WORKS + '</a></p>';
}
