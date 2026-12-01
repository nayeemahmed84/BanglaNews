import { describe, it, expect, beforeEach } from 'vitest';
import {
    classifyTextBlock,
    scoreJournalisticProse,
    isFooterOrBoilerplate,
    hashArticleBlock,
    splitIntoSentences,
    formatPlainTextForReadability,
    formatArticleHtmlForReadability,
} from './articleCleaner';
import { cleanArticleDom, extractArticleFromHtml, scrapeArticle } from '../services/articleScraper';
import { setupTestDatabase } from '../services/database/testHelpers';
import {
    recordArticleBlockFingerprints,
    getLearnedBoilerplateHashes,
    clearLearnedBoilerplateCache,
} from '../services/database/repositories/boilerplateRepository';

const KALBELA_MASTHEAD_TEXT = `
সম্পাদক: সন্তোষ শর্মা । প্রকাশক: মিয়া নুরুদ্দিন আহাম্মেদ অপু

কালবেলা মিডিয়া লিমিটেডের পক্ষে প্রকাশক কর্তৃক নিউমার্কেট সিটি কমপ্লেক্স, ৪৪/১, রহিম স্কয়ার, নিউমার্কেট, ঢাকা থেকে প্রকাশিত এবং ২৮/বি, টয়েনবি সার্কুলার রোড, মতিঝিল ঢাকা, শরীয়তপুর প্রিন্টিং প্রেস থেকে মুদ্রিত।

ফোন : +৮৮ ০২ ৫৫১৬১৬৬২, +৮৮ ০২ ৫৫১৬১৬৬৩ ।
ফ্যাক্স : +৮৮ ০২ ৫৫১৬১৬৬৪ । ই-মেইল: [email protected].
সার্কুলেশন : ফোন: ০১৭৩০ ০৯৩৩৪৭ । বিশ্বাস বিল্ডার্স লিমিটেডের একটি প্রকাশনা।
`;

describe('articleCleaner intelligent news vs. non-news classification', () => {
    it('detects the exact Kalbela publisher masthead/imprint footer as non-news boilerplate', () => {
        expect(isFooterOrBoilerplate(KALBELA_MASTHEAD_TEXT)).toBe(true);

        const html = `
            <div>
                <p>সম্পাদক: সন্তোষ শর্মা । প্রকাশক: মিয়া নুরুদ্দিন আহাম্মেদ অপু</p>
                <p>কালবেলা মিডিয়া লিমিটেডের পক্ষে প্রকাশক কর্তৃক নিউমার্কেট সিটি কমপ্লেক্স, ৪৪/১, রহিম স্কয়ার, নিউমার্কেট, ঢাকা থেকে প্রকাশিত এবং ২৮/বি, টয়েনবি সার্কুলার রোড, মতিঝিল ঢাকা, শরীয়তপুর প্রিন্টিং প্রেস থেকে মুদ্রিত।</p>
                <p>ফোন : +৮৮ ০২ ৫৫১৬১৬৬২, +৮৮ ০২ ৫৫১৬১৬৬৩ ।</p>
                <p>ফ্যাক্স : +৮৮ ০২ ৫৫১৬১৬৬৪ । ই-মেইল: [email protected].</p>
                <p>সার্কুলেশন : ফোন: ০১৭৩০ ০৯৩৩৪৭ । বিশ্বাস বিল্ডার্স লিমিটেডের একটি প্রকাশনা।</p>
            </div>
        `;
        const cleaned = cleanArticleDom(html);
        expect(cleaned.replace(/<[^>]+>/g, '').trim()).toBe('');
    });

    it('strips appended masthead/contact footer from a real article while keeping all news paragraphs', () => {
        const mixedHtml = `
            <article>
                <p>রাজধানীর ঐতিহ্যবাহী উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের সিদ্ধান্ত নিয়েছে কর্তৃপক্ষ।</p>
                <p>মঙ্গলবার শিক্ষা মন্ত্রণালয়ের এক প্রজ্ঞাপনে এই তথ্য জানানো হয়েছে এবং আগামী শিক্ষাবর্ষ থেকে নতুন নাম কার্যকর হবে বলে উল্লেখ করা হয়েছে।</p>
                <p>সম্পাদক: সন্তোষ শর্মা । প্রকাশক: মিয়া নুরুদ্দিন আহাম্মেদ অপু</p>
                <p>কালবেলা মিডিয়া লিমিটেডের পক্ষে প্রকাশক কর্তৃক নিউমার্কেট সিটি কমপ্লেক্স, ৪৪/১, রহিম স্কয়ার, নিউমার্কেট, ঢাকা থেকে প্রকাশিত এবং ২৮/বি, টয়েনবি সার্কুলার রোড, মতিঝিল ঢাকা, শরীয়তপুর প্রিন্টিং প্রেস থেকে মুদ্রিত।</p>
                <p>ফোন : +৮৮ ০২ ৫৫১৬১৬৬২, +৮৮ ০২ ৫৫১৬১৬৬৩ ।</p>
                <p>ফ্যাক্স : +৮৮ ০২ ৫৫১৬১৬৬৪ । ই-মেইল: [email protected].</p>
                <p>সার্কুলেশন : ফোন: ০১৭৩০ ০৯৩৩৪৭ । বিশ্বাস বিল্ডার্স লিমিটেডের একটি প্রকাশনা।</p>
            </article>
        `;

        const cleaned = cleanArticleDom(mixedHtml);
        expect(cleaned).toContain('উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের');
        expect(cleaned).toContain('শিক্ষা মন্ত্রণালয়ের এক প্রজ্ঞাপনে');
        expect(cleaned).not.toContain('সন্তোষ শর্মা');
        expect(cleaned).not.toContain('প্রিন্টিং প্রেস');
        expect(cleaned).not.toContain('[email protected]');
        expect(cleaned).not.toContain('বিশ্বাস বিল্ডার্স');
    });

    it('rejects Kalbela footer-only HTML in scrapeArticle and falls back to rendered HTML', async () => {
        const footerOnlyHtml = `
            <html>
              <head><title>উদয়ন স্কুলের নাম পরিবর্তন</title></head>
              <body>
                <div class="dtl_content_block">
                  <p>সম্পাদক: সন্তোষ শর্মা । প্রকাশক: মিয়া নুরুদ্দিন আহাম্মেদ অপু</p>
                  <p>কালবেলা মিডিয়া লিমিটেডের পক্ষে প্রকাশক কর্তৃক নিউমার্কেট সিটি কমপ্লেক্স, ৪৪/১, রহিম স্কয়ার, নিউমার্কেট, ঢাকা থেকে প্রকাশিত এবং ২৮/বি, টয়েনবি সার্কুলার রোড, মতিঝিল ঢাকা, শরীয়তপুর প্রিন্টিং প্রেস থেকে মুদ্রিত।</p>
                  <p>ফোন : +৮৮ ০২ ৫৫১৬১৬৬২, +৮৮ ০২ ৫৫১৬১৬৬৩ ।</p>
                  <p>ফ্যাক্স : +৮৮ ০২ ৫৫১৬১৬৬৪ । ই-মেইল: [email protected].</p>
                  <p>সার্কুলেশন : ফোন: ০১৭৩০ ০৯৩৩৪৭ । বিশ্বাস বিল্ডার্স লিমিটেডের একটি প্রকাশনা।</p>
                </div>
              </body>
            </html>
        `;

        const realRenderedHtml = `
            <html>
              <head><title>উদয়ন স্কুলের নাম পরিবর্তন</title></head>
              <body>
                <article class="dtl_content_block">
                  <p>ঢাকা বিশ্ববিদ্যালয় এলাকায় অবস্থিত ঐতিহ্যবাহী উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের উদ্যোগ নেওয়া হয়েছে।</p>
                  <p>বিদ্যালয়ের পরিচালনা পর্ষদের সাম্প্রতিক বৈঠকে এ বিষয়ে প্রাথমিক সিদ্ধান্ত গৃহীত হয় বলে সংশ্লিষ্ট সূত্র নিশ্চিত করেছে।</p>
                </article>
              </body>
            </html>
        `;

        const primary = await extractArticleFromHtml(footerOnlyHtml, 'https://www.kalbela.com/national/12345', 'kalbela');
        expect(primary?.best).toBeNull();

        const scraped = await scrapeArticle('https://www.kalbela.com/national/12345', 'kalbela', {
            fetcher: async () => footerOnlyHtml,
            renderedFetcher: async () => realRenderedHtml,
        });
        expect(scraped).toBeTruthy();
        expect(scraped?.content).toContain('উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের');
        expect(scraped?.content).not.toContain('সন্তোষ শর্মা');
    });

    it('does NOT falsely remove genuine news prose that happens to mention an editor or a single phone number', () => {
        const realNewsPara = 'সংবাদ সম্মেলনে দৈনিক পত্রিকার সম্পাদক জানান, গণমাধ্যমের স্বাধীনতা রক্ষায় সবাইকে ঐক্যবদ্ধ হয়ে কাজ করতে হবে। তিনি আরও বলেন, সাংবাদিকদের নিরাপত্তা নিশ্চিত করা রাষ্ট্রের দায়িত্ব এবং এই বিষয়ে দ্রুত পদক্ষেপ নেওয়া প্রয়োজন। এছাড়াও যেকোনো জরুরি প্রয়োজনে পুলিশের হেল্পলাইন নম্বরে যোগাযোগ করার পরামর্শ দেওয়া হয়েছে।';
        const result = classifyTextBlock(realNewsPara, { position: 'middle' });
        expect(result.isBoilerplate).toBe(false);
    });
});

describe('articleCleaner readability formatting', () => {
    it('splits Bangla and English sentences accurately without breaking abbreviations or decimals', () => {
        const text = 'ড. মুহাম্মদ ইউনূস আজ ঢাকায় বক্তব্য দিয়েছেন। দেশের জিডিপি প্রবৃদ্ধি ৫.৫ শতাংশ হবে বলে আশা করা হচ্ছে। Mr. Rahman also attended the 3.14 km event. সবাই এই উদ্যোগকে স্বাগত জানিয়েছেন।';
        const sentences = splitIntoSentences(text);
        expect(sentences).toHaveLength(4);
        expect(sentences[0]).toContain('ড. মুহাম্মদ ইউনূস');
        expect(sentences[1]).toContain('৫.৫ শতাংশ');
        expect(sentences[2]).toContain('Mr. Rahman');
        expect(sentences[2]).toContain('3.14 km');
    });

    it('splits a long wall-of-text <p> into smaller scannable <p> chunks and converts <br><br> into paragraphs', () => {
        const longWall = `
            <p>
                প্রথম বাক্যে রাজধানীর যানজট নিরসনে নতুন মেট্রোরেল রুটের ঘোষণা দেওয়া হয়েছে।
                দ্বিতীয় বাক্যে বলা হয়েছে আগামী মাস থেকে সম্ভাব্যতা যাচাইয়ের কাজ শুরু হবে।
                তৃতীয় বাক্যে পরিবহন বিশেষজ্ঞরা এই প্রকল্পকে সময়োপযোগী বলে অভিহিত করেছেন।
                চতুর্থ বাক্যে উল্লেখ করা হয়েছে যে এতে প্রতিদিন লাখো যাত্রী উপকৃত হবেন।
                পঞ্চম বাক্যে অর্থ মন্ত্রণালয়ের অনুমোদনের বিষয়টি নিশ্চিত করা হয়েছে।
                ষষ্ঠ বাক্যে প্রকল্পের সময়সীমা তিন বছর নির্ধারণ করা হয়েছে বলে জানানো হয়।
            </p>
            <p>অংশ একের প্রথম কথা।<br><br>অংশ দুইয়ের দ্বিতীয় কথা।</p>
        `;

        const formatted = formatArticleHtmlForReadability(longWall);
        const parser = new DOMParser();
        const doc = parser.parseFromString(formatted, 'text/html');
        const paragraphs = Array.from(doc.querySelectorAll('p'));

        // 6 sentences in the first <p> -> 3 chunks of 2 sentences, plus 2 paragraphs from <br><br> = 5 total
        expect(paragraphs.length).toBeGreaterThanOrEqual(5);
        expect(paragraphs[0].textContent).toContain('প্রথম বাক্যে');
        expect(paragraphs[0].textContent).toContain('দ্বিতীয় বাক্যে');
        expect(paragraphs[0].textContent).not.toContain('তৃতীয় বাক্যে');
    });

    it('filters boilerplate lines and chunks long prose in plain-text fallback mode', () => {
        const raw = [
            'রাজধানীর বিভিন্ন এলাকায় আজ সকাল থেকে হালকা বৃষ্টিপাত হয়েছে। আবহাওয়া অধিদপ্তর জানিয়েছে আগামী ২৪ ঘণ্টায় তাপমাত্রা কিছুটা কমতে পারে। এতে নগরবাসীর মধ্যে স্বস্তি ফিরে এসেছে। তবে নিম্নচাপের প্রভাবে উপকূলীয় এলাকায় ঝোড়ো হাওয়া বয়ে যেতে পারে।',
            'সম্পাদক: সন্তোষ শর্মা । প্রকাশক: মিয়া নুরুদ্দিন আহাম্মেদ অপু',
            'ফোন : +৮৮ ০২ ৫৫১৬১৬৬২, +৮৮ ০২ ৫৫১৬১৬৬৩ ।',
        ].join('\n');

        const paragraphs = formatPlainTextForReadability(raw);
        expect(paragraphs.length).toBeGreaterThanOrEqual(2);
        expect(paragraphs.join(' ')).toContain('হালকা বৃষ্টিপাত');
        expect(paragraphs.join(' ')).not.toContain('সন্তোষ শর্মা');
        expect(paragraphs.join(' ')).not.toContain('৫৫১৬১৬৬২');
    });

    it('splits long <p> elements containing <strong> and <a> without corrupting inline markup, styles lead & pull-quotes', () => {
        const richWall = `
            <p>
                <strong>মেট্রোরেল কর্তৃপক্ষ</strong> জানিয়েছে, রাজধানীর যানজট নিরসনে নতুন রুট চালু হচ্ছে।
                দ্বিতীয় বাক্যে বলা হয়েছে <a href="https://example.com/metro">বিস্তারিত পরিকল্পনা</a> আগামী সপ্তাহে প্রকাশ করা হবে।
                তৃতীয় বাক্যে পরিবহন বিশেষজ্ঞরা এই উদ্যোগকে অত্যন্ত ইতিবাচক বলে অভিহিত করেছেন।
                চতুর্থ বাক্যে উল্লেখ করা হয়েছে যে এতে প্রতিদিন লাখো যাত্রী উপকৃত হবেন।
            </p>
            <p>“নতুন মেট্রোরেল রুট চালু হলে রাজধানীর যাতায়াত ব্যবস্থায় যুগান্তকারী পরিবর্তন আসবে এবং মানুষের কর্মঘণ্টা সাশ্রয় হবে।”</p>
        `;

        const formatted = formatArticleHtmlForReadability(richWall);
        const parser = new DOMParser();
        const doc = parser.parseFromString(formatted, 'text/html');
        const paragraphs = Array.from(doc.querySelectorAll('p'));
        const pullQuote = doc.querySelector('blockquote.article-pullquote');

        expect(paragraphs.length).toBeGreaterThanOrEqual(2);
        expect(paragraphs[0].classList.contains('article-lead-p')).toBe(true);
        expect(doc.querySelector('strong')?.textContent).toBe('মেট্রোরেল কর্তৃপক্ষ');
        expect(doc.querySelector('a')?.getAttribute('href')).toBe('https://example.com/metro');
        expect(pullQuote).not.toBeNull();
        expect(pullQuote?.textContent).toContain('যুগান্তকারী পরিবর্তন');
    });
});

describe('articleCleaner advanced intelligence (prose island, inline surgery, dedupe, SQLite fingerprinting)', () => {
    beforeEach(async () => {
        clearLearnedBoilerplateCache();
    });

    it('strips headline echoes, duplicate paragraphs, leading/trailing chrome, and glued inline noise while styling datelines', () => {
        const title = 'উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের সিদ্ধান্ত';
        const dirty = `
            <div>Home > National > Education</div>
            <div>Share Tweet Print</div>
            <h2>উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের সিদ্ধান্ত</h2>
            <p>অনলাইন ডেস্ক: ঢাকা: রাজধানীর ঐতিহ্যবাহী উদয়ন উচ্চ মাধ্যমিক বিদ্যালয়ের নাম পরিবর্তনের সিদ্ধান্ত নিয়েছে কর্তৃপক্ষ।</p>
            <p>শিক্ষা মন্ত্রণালয়ের এক প্রজ্ঞাপনে জানানো হয়েছে, আগামী শিক্ষাবর্ষ থেকে নতুন নাম কার্যকর হবে এবং শিক্ষার্থীরা এতে উপকৃত হবেন বলে সংশ্লিষ্ট কর্মকর্তারা জানিয়েছেন।</p>
            <p>শিক্ষা মন্ত্রণালয়ের এক প্রজ্ঞাপনে জানানো হয়েছে, আগামী শিক্ষাবর্ষ থেকে নতুন নাম কার্যকর হবে এবং শিক্ষার্থীরা এতে উপকৃত হবেন বলে সংশ্লিষ্ট কর্মকর্তারা জানিয়েছেন।</p>
            <p>বিদ্যালয়ের পরিচালনা পর্ষদের বৈঠকে এ বিষয়ে চূড়ান্ত অনুমোদন দেওয়া হয় বলে জানা গেছে। /এসএনআর/এএসএম</p>
            <div>Comments (0)</div>
            <div><a href="/next">পরবর্তী সংবাদ</a></div>
        `;

        const cleaned = cleanArticleDom(dirty, { title });
        const parser = new DOMParser();
        const doc = parser.parseFromString(cleaned, 'text/html');

        // Breadcrumb, share bar, headline echo, trailing comment & link removed
        expect(cleaned).not.toContain('Home > National');
        expect(cleaned).not.toContain('Share Tweet Print');
        expect(doc.querySelector('h2')).toBeNull();
        expect(cleaned).not.toContain('Comments (0)');
        expect(cleaned).not.toContain('পরবর্তী সংবাদ');

        // Inline surgery: desk prefix & trailing reporter initials removed, dateline styled
        expect(cleaned).not.toContain('অনলাইন ডেস্ক:');
        expect(cleaned).not.toContain('/এসএনআর/এএসএম');
        expect(doc.querySelector('strong.article-dateline')?.textContent).toBe('ঢাকা:');

        // Duplicate paragraph appears only once
        const matches = cleaned.match(/শিক্ষা মন্ত্রণালয়ের এক প্রজ্ঞাপনে/g) || [];
        expect(matches).toHaveLength(1);
    });

    it('scores positive journalistic prose higher than non-sentence widget chrome', () => {
        const newsScore = scoreJournalisticProse(
            'আবহাওয়া অধিদপ্তর জানিয়েছে, আগামী ২৪ ঘণ্টায় দেশের বিভিন্ন স্থানে হালকা বৃষ্টি হতে পারে। এতে তাপমাত্রা কিছুটা কমবে বলে কর্মকর্তারা জানান।'
        );
        const chromeScore = scoreJournalisticProse('Share on Facebook | Follow us', {
            dominantScript: 'bangla',
            linkRatio: 0.9,
        });
        expect(newsScore).toBeGreaterThan(4);
        expect(chromeScore).toBe(0);
    });

    it('learns unseen site boilerplate across 3 distinct articles in SQLite and strips it automatically', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const customBoilerplate = 'এই পোর্টালের যেকোনো লেখা বা ছবি বিনা অনুমতিতে পুনঃপ্রকাশ করা সম্পূর্ণ নিষিদ্ধ বলে গণ্য হবে।';
        const uniqueNews1 = 'খুলনায় নতুন শিল্পাঞ্চল স্থাপনের কাজ দ্রুত এগিয়ে চলছে বলে জানিয়েছেন সংশ্লিষ্ট কর্মকর্তারা।';
        const uniqueNews2 = 'সিলেটে চা উৎপাদনে চলতি মৌসুমে নতুন রেকর্ড গড়েছে বাগান মালিকরা।';
        const uniqueNews3 = 'রাজশাহীতে আমের বাম্পার ফলনের আশা করছেন স্থানীয় চাষিরা।';

        // Reopening article-1 twice must NOT inflate seen_count
        await recordArticleBlockFingerprints('custom-portal', 'art-1', [uniqueNews1, customBoilerplate] as never[]);
        await recordArticleBlockFingerprints('custom-portal', 'art-1', [uniqueNews1, customBoilerplate] as never[]);
        let learned = await getLearnedBoilerplateHashes('custom-portal');
        expect(learned.has(hashArticleBlock(customBoilerplate))).toBe(false);

        // Seen across 3 distinct articles -> automatically learned as boilerplate!
        await recordArticleBlockFingerprints('custom-portal', 'art-2', [uniqueNews2, customBoilerplate] as never[]);
        await recordArticleBlockFingerprints('custom-portal', 'art-3', [uniqueNews3, customBoilerplate] as never[]);

        learned = await getLearnedBoilerplateHashes('custom-portal');
        expect(learned.has(hashArticleBlock(customBoilerplate))).toBe(true);
        expect(learned.has(hashArticleBlock(uniqueNews1))).toBe(false);

        const articleHtml = `
            <article>
                <p>${uniqueNews3}</p>
                <p>${customBoilerplate}</p>
            </article>
        `;
        const cleaned = cleanArticleDom(articleHtml, { learnedHashes: learned });
        expect(cleaned).toContain('রাজশাহীতে আমের বাম্পার ফলনের');
        expect(cleaned).not.toContain('বিনা অনুমতিতে পুনঃপ্রকাশ');
    });

    it('strips standalone in-article ad-slot labels (e.g. Jago News বিজ্ঞাপন) while keeping prose mentioning বিজ্ঞাপন', () => {
        const html = `
            <article>
                <p>জয়পুরহাটের পাঁচবিবিতে মানবপাচার চক্রের সক্রিয় সদস্য সন্দেহে এক দম্পতিসহ তিনজনকে আটক করেছে বর্ডার গার্ড বাংলাদেশ (বিজিবি)।</p>
                <div class="inline-ad select-none flex flex-col items-center justify-center w-full mx-auto my-4">
                    <span class="text-[11px] text-gray-400 uppercase tracking-widest mb-1 font-sans select-none">বিজ্ঞাপন</span>
                </div>
                <p>আটককৃতরা হলেন- জেলার পাঁচবিবির ভুইডোবা গ্রামের মৃত আব্দুল লতিফের ছেলে এনামুল হক।</p>
                <p>সরকারি বিজ্ঞাপন প্রকাশের বিষয়ে নতুন নীতিমালা জারি করা হয়েছে বলে সংশ্লিষ্ট কর্মকর্তা জানিয়েছেন।</p>
                <div><small>Advertisement</small></div>
            </article>
        `;

        const cleaned = cleanArticleDom(html);
        expect(cleaned).toContain('জয়পুরহাটের পাঁচবিবিতে মানবপাচার চক্রের');
        expect(cleaned).toContain('আটককৃতরা হলেন');
        expect(cleaned).toContain('সরকারি বিজ্ঞাপন প্রকাশের বিষয়ে');
        expect(cleaned).not.toContain('inline-ad');
        expect(cleaned).not.toContain('>বিজ্ঞাপন<');
        expect(cleaned).not.toContain('Advertisement');
    });

    it('strips in-article display ad banner images (alt="Advertisement", /advertisements/, IAB sizes, onelink.to) while keeping news photos', () => {
        const html = `
            <article>
                <p>A National Dialogue on Protection from Sexual Exploitation was held at the British Council Auditorium in Dhaka on Tuesday.</p>
                <a class="float-right ml-4" rel="noopener noreferrer" target="_blank" href="https://onelink.to/nagadapp">
                    <img src="https://thefe-bd.sgp1.cdn.digitaloceanspaces.com/advertisements/179218/gdn-300x250.gif" width="300" height="90" alt="Advertisement">
                </a>
                <figure>
                    <img src="https://cdn.example.com/news/2026/12/dialogue-dhaka.jpg" alt="Participants at the dialogue in Dhaka">
                </figure>
                <p>Government representatives, development partners, UN agencies, and civil society organisations participated in the event.</p>
            </article>
        `;

        const cleaned = cleanArticleDom(html);
        expect(cleaned).toContain('National Dialogue on Protection');
        expect(cleaned).toContain('Government representatives');
        expect(cleaned).toContain('dialogue-dhaka.jpg');
        expect(cleaned).not.toContain('nagadapp');
        expect(cleaned).not.toContain('gdn-300x250.gif');
        expect(cleaned).not.toContain('advertisements/179218');
    });
});
