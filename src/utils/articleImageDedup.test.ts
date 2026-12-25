import { describe, it, expect } from 'vitest';
import { deduplicateArticleImages, isSocialOrFramedImageUrl } from './articleImageDedup';

describe('deduplicateArticleImages', () => {
    it('promotes the clean body image over RisingBD /SM/ framed og:image and removes the duplicate', () => {
        const ogFramed = 'https://cdn.risingbd.com/media/imgAll/2026December/SM/suvendu-2612251800.jpg';
        const cleanBody = 'https://cdn.risingbd.com/media/imgAll/2026December/suvendu-2612251800.jpg';
        const html = `
            <figure>
                <img src="${cleanBody}" alt="শুভেন্দু অধিকারী" />
                <figcaption>শুভেন্দু অধিকারী। ফাইল ছবি</figcaption>
            </figure>
            <p>শেখ হাসিনার দেশে ফেরা নিয়ে অবস্থান বদলালেন পশ্চিমবঙ্গের বিরোধী দলনেতা শুভেন্দু অধিকারী।</p>
        `;

        const result = deduplicateArticleImages(html, ogFramed, {
            sourceId: 'risingbd',
            articleUrl: 'https://www.risingbd.com/politics/news/123456',
        });

        expect(result.promotedBodyImage).toBe(true);
        expect(result.leadImage).toBe(cleanBody);
        expect(result.removedCount).toBe(1);
        expect(result.html).not.toContain('<img');
        expect(result.html).not.toContain('ফাইল ছবি');
        expect(result.html).toContain('শেখ হাসিনার দেশে ফেরা');
    });

    it('removes a pre-prose leading duplicate even when og:image uses a completely different filename', () => {
        const ogComposite = 'https://cdn.risingbd.com/media/imgAll/2026December/walton-frame-999888.jpg';
        const cleanBody = 'https://cdn.risingbd.com/media/imgAll/2026December/suvendu-raw-111222.jpg';
        const html = `
            <div><img src="${cleanBody}" alt="Photo" /></div>
            <p>বাংলাদেশের ক্ষমতাচ্যুত প্রধানমন্ত্রী শেখ হাসিনার দেশে ফেরা নিয়ে এবার মন্তব্য করতে রাজি হননি শুভেন্দু অধিকারী।</p>
        `;

        const result = deduplicateArticleImages(html, ogComposite, {
            sourceId: 'risingbd',
            articleUrl: 'https://www.risingbd.com/politics/news/123456',
        });

        expect(result.promotedBodyImage).toBe(true);
        expect(result.leadImage).toBe(cleanBody);
        expect(result.removedCount).toBe(1);
        expect(result.html).not.toContain(cleanBody);
        expect(result.html).toContain('মন্তব্য করতে রাজি হননি');
    });

    it('matches image variants across -og, _fb, resized suffixes, and Next.js proxy URLs', () => {
        const lead = 'https://www.ittefaq.com.bd/_next/image?url=https%3A%2F%2Fcdn.ittefaq.com.bd%2Fuploads%2F2026%2F12%2Fnews-photo-778899-og.jpg&w=1200&q=75';
        const bodyImg = 'https://cdn.ittefaq.com.bd/uploads/2026/12/news-photo-778899-800x450.jpg';
        const html = `
            <p>প্রথম অনুচ্ছেদে বিস্তারিত সংবাদ প্রতিবেদন দেওয়া হয়েছে যা যথেষ্ট দীর্ঘ ও তথ্যবহুল।</p>
            <figure><img src="${bodyImg}" alt="Ittefaq" /></figure>
            <p>দ্বিতীয় অনুচ্ছেদ।</p>
        `;

        const result = deduplicateArticleImages(html, lead, {
            articleUrl: 'https://www.ittefaq.com.bd/national/123',
        });

        expect(result.removedCount).toBe(1);
        expect(result.html).not.toContain(bodyImg);
        expect(result.html).toContain('প্রথম অনুচ্ছেদে');
        expect(result.html).toContain('দ্বিতীয় অনুচ্ছেদ');
    });

    it('preserves a genuinely different inline image that appears after substantive prose', () => {
        const lead = 'https://cdn.prothomalo.com/prothomalo-bangla/2026-12/lead-hero-111111.jpg';
        const inlineImg = 'https://cdn.prothomalo.com/prothomalo-bangla/2026-12/inline-photo-222222.jpg';
        const html = `
            <p>দেশের অর্থনীতি ও বাণিজ্য খাতে নতুন সম্ভাবনার সৃষ্টি হয়েছে বলে বিশ্লেষকরা মত দিয়েছেন।</p>
            <figure><img src="${inlineImg}" alt="Different" /><figcaption>ভিন্ন একটি ছবি</figcaption></figure>
            <p>দ্বিতীয় অনুচ্ছেদে আরও তথ্য দেওয়া হয়েছে।</p>
        `;

        const result = deduplicateArticleImages(html, lead, { sourceId: 'prothom-alo' });

        expect(result.removedCount).toBe(0);
        expect(result.promotedBodyImage).toBe(false);
        expect(result.leadImage).toBe(lead);
        expect(result.html).toContain(inlineImg);
    });

    it('removes duplicate copies of the same photo repeated inside the article body', () => {
        const lead = 'https://cdn.example.com/lead-unique-000.jpg';
        const repeated = 'https://cdn.example.com/inline-repeat-445566.jpg';
        const html = `
            <p>প্রথম অনুচ্ছেদে বিস্তারিত সংবাদ প্রতিবেদন দেওয়া হয়েছে যা যথেষ্ট দীর্ঘ ও তথ্যবহুল।</p>
            <figure><img src="${repeated}" alt="First" /></figure>
            <p>মাঝের অনুচ্ছেদ।</p>
            <figure><img src="${repeated}?w=600" alt="Duplicate" /></figure>
        `;

        const result = deduplicateArticleImages(html, lead);

        expect(result.removedCount).toBe(1);
        expect(result.html.match(/inline-repeat-445566\.jpg/g)).toHaveLength(1);
    });

    it('ignores placeholder-news.jpg as a lead image so valid leading photos stay visible', () => {
        const bodyImg = 'https://cdn.example.com/valid-hero-998877.jpg';
        const html = `<figure><img src="${bodyImg}" alt="Valid" /></figure><p>সংবাদের মূল বিবরণ এখানে।</p>`;
        const result = deduplicateArticleImages(html, '/placeholder-news.jpg');
        expect(result.removedCount).toBe(0);
        expect(result.html).toContain(bodyImg);
    });

    it('detects social/framed image URLs accurately without false positives on generic paths', () => {
        expect(isSocialOrFramedImageUrl('https://cdn.risingbd.com/media/imgAll/2026/SM/abc.jpg')).toBe(true);
        expect(isSocialOrFramedImageUrl('https://example.com/og/abc-123.jpg')).toBe(true);
        expect(isSocialOrFramedImageUrl('https://example.com/uploads/abc-123-og.jpg')).toBe(true);
        expect(isSocialOrFramedImageUrl('https://example.com/uploads/smart-phone.jpg')).toBe(false);
        expect(isSocialOrFramedImageUrl('https://example.com/cms/photo-12345.jpg')).toBe(false);
    });
});
