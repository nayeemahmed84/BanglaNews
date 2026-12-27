import { describe, it, expect, beforeEach } from 'vitest';
import {
    classifyTextBlock,
    scoreJournalisticProse,
    isFooterOrBoilerplate,
    hashArticleBlock,
    splitIntoSentences,
    formatPlainTextForReadability,
    formatArticleHtmlForReadability,
    decodeStrayHtmlEntities,
    stripUserNoiseFromString,
    stripLeadingDecorativeSymbols,
    extractLeadingSymbolCandidates,
} from './articleCleaner';
import { cleanArticleDom, extractArticleFromHtml, scrapeArticle } from '../services/articleScraper';
import { setupTestDatabase } from '../services/database/testHelpers';
import {
    recordArticleBlockFingerprints,
    getLearnedBoilerplateHashes,
    getLearnedCleanerProfile,
    recordCleanerObservations,
    addUserCleanerPattern,
    removeUserCleanerPattern,
    listUserCleanerPatterns,
    clearLearnedBoilerplateCache,
} from '../services/database/repositories/boilerplateRepository';
import { createEmptyCleanerObservation } from './articleCleaner';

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

    it('produces identical fingerprints for rotating date/month/URL/email boilerplate across days', () => {
        const day1 = 'প্রকাশিত: ০২ ডিসেম্বর ২০২৬, সোমবার | যোগাযোগ: desk@portal.com | https://portal.com/a';
        const day2 = 'প্রকাশিত: ১৫ জানুয়ারি ২০২৭, বৃহস্পতিবার | যোগাযোগ: editor@portal.com | https://portal.com/b';
        expect(hashArticleBlock(day1)).toBeTruthy();
        expect(hashArticleBlock(day1)).toBe(hashArticleBlock(day2));
    });

    it('strips mid-article inline Read-More cards, social embed stubs, paywall prompts, and dangling trailing headings while protecting genuine journalism', () => {
        const html = `
            <article>
                <div>প্রচ্ছদ > জাতীয় > রাজধানী</div>
                <p>রাজধানীর যানজট নিরসনে নতুন উড়ালসড়ক নির্মাণের অনুমোদন দিয়েছে সরকার।</p>
                <p>আরও পড়ুন: <a href="/news/999">ঢাকায় নতুন মেট্রোরেল রুটের সম্ভাব্যতা যাচাই শুরু</a></p>
                <p>Read also: <a href="/news/888">Dhaka Metro Rail expansion approved</a></p>
                <p>View this post on Instagram</p>
                <p>সড়ক পরিবহন মন্ত্রণালয়ের সচিব বলেন, “নতুন এই প্রকল্প বাস্তবায়িত হলে নগরবাসীর যাতায়াত সহজ হবে এবং অর্থনৈতিক কার্যক্রম আরও গতিশীল হবে।” এছাড়া সামাজিক যোগাযোগমাধ্যমে ছড়ানো গুজব ও কুকিজ ব্যবহার নিয়ে সতর্ক থাকার পরামর্শ দেন তিনি।</p>
                <p>Subscribe to read the full story and unlock full access.</p>
                <h3>আরও দেখুন</h3>
            </article>
        `;

        const cleaned = cleanArticleDom(html);
        expect(cleaned).toContain('নতুন উড়ালসড়ক নির্মাণের অনুমোদন');
        expect(cleaned).toContain('সড়ক পরিবহন মন্ত্রণালয়ের সচিব বলেন');
        expect(cleaned).not.toContain('প্রচ্ছদ > জাতীয়');
        expect(cleaned).not.toContain('আরও পড়ুন:');
        expect(cleaned).not.toContain('Read also:');
        expect(cleaned).not.toContain('View this post on Instagram');
        expect(cleaned).not.toContain('Subscribe to read');
        expect(cleaned).not.toContain('আরও দেখুন');
    });

    it('performs DOM-aware inline surgery on wrapped prefixes/suffixes, English datelines, and glued Bangla punctuation (idempotently)', () => {
        const html = `
            <article>
                <p><strong>অনলাইন ডেস্ক:</strong> বগুড়া: শহরের প্রধান সড়কে নতুন ট্রাফিক সিগন্যাল চালু হয়েছে ।নগরবাসী এই উদ্যোগকে স্বাগত জানিয়েছেন ,বলে জানা গেছে। <span>/এসএনআর/এএসএম</span></p>
                <p>দ্বিতীয় পর্যায়ে আরও দশটি মোড়ে আধুনিক ক্যামেরা বসানো হবে বলে সংশ্লিষ্ট কর্তৃপক্ষ জানিয়েছে। <strong>আরও পড়ুন: </strong><a href="/more">বগুড়ায় নতুন প্রকল্প</a></p>
            </article>
        `;

        const cleanedOnce = cleanArticleDom(html);
        const cleanedTwice = cleanArticleDom(cleanedOnce);
        const doc = new DOMParser().parseFromString(cleanedTwice, 'text/html');

        expect(cleanedTwice).not.toContain('অনলাইন ডেস্ক');
        expect(cleanedTwice).not.toContain('/এসএনআর/এএসএম');
        expect(cleanedTwice).not.toContain('আরও পড়ুন');
        expect(cleanedTwice).toContain('হয়েছে। নগরবাসী');
        expect(cleanedTwice).toContain('জানিয়েছেন, বলে');
        expect(doc.querySelectorAll('strong.article-dateline')).toHaveLength(1);
        expect(doc.querySelector('strong.article-dateline')?.textContent).toBe('বগুড়া:');

        const enHtml = `<article><p>DHAKA, Dec 2 (UNB) – The Ministry of Finance announced a new digital tax initiative today. <strong>(UNB)</strong></p></article>`;
        const enCleaned = cleanArticleDom(enHtml);
        const enDoc = new DOMParser().parseFromString(enCleaned, 'text/html');
        expect(enDoc.querySelector('strong.article-dateline')?.textContent).toBe('DHAKA, Dec 2 (UNB):');
        expect(enCleaned).not.toContain('<strong>(UNB)</strong>');
    });

    it('deduplicates truncated lead echoes (keeping the fuller paragraph) and consecutive identical headings', () => {
        const html = `
            <article>
                <p>রাজধানীর যানজট নিরসনে নতুন মেট্রোরেল রুট নির্মাণের সিদ্ধান্ত নিয়েছে সরকার।</p>
                <p>রাজধানীর যানজট নিরসনে নতুন মেট্রোরেল রুট নির্মাণের সিদ্ধান্ত নিয়েছে সরকার এবং আগামী মাস থেকেই এর সম্ভাব্যতা যাচাইয়ের কাজ শুরু হবে বলে জানিয়েছেন কর্মকর্তারা।</p>
                <h3>প্রকল্পের বিবরণ</h3>
                <h3>প্রকল্পের বিবরণ</h3>
                <p>এই প্রকল্পে মোট ব্যয় ধরা হয়েছে পনেরো হাজার কোটি টাকা এবং তিন বছরের মধ্যে কাজ শেষ হবে।</p>
            </article>
        `;

        const cleaned = cleanArticleDom(html);
        const doc = new DOMParser().parseFromString(cleaned, 'text/html');
        const paragraphs = Array.from(doc.querySelectorAll('p'));
        const headings = Array.from(doc.querySelectorAll('h3'));

        expect(paragraphs).toHaveLength(2);
        expect(paragraphs[0].textContent).toContain('সম্ভাব্যতা যাচাইয়ের কাজ শুরু হবে');
        expect(headings).toHaveLength(1);
    });

    it('handles glued Bangla dari, English initials, leaf prose <div>s, single <br> breaks, bold subheadings, and straight pull-quotes', () => {
        const glued = 'প্রথম বাক্য শেষ হয়েছে।দ্বিতীয় বাক্য এখানে শুরু। A. K. Fazlul Huq spoke on Dec. 2 in Dhaka. তৃতীয় বাক্য শেষ।';
        const sentences = splitIntoSentences(glued);
        expect(sentences).toHaveLength(4);
        expect(sentences[2]).toContain('A. K. Fazlul Huq');
        expect(sentences[2]).toContain('Dec. 2');

        const richHtml = `
            <div>প্রথম অনুচ্ছেদে জানানো হয়েছে যে দেশের রপ্তানি আয় চলতি অর্থবছরে উল্লেখযোগ্য হারে বৃদ্ধি পেয়েছে।<br>দ্বিতীয় অনুচ্ছেদে অর্থনীতিবিদরা বলেছেন যে তৈরি পোশাক খাতের পাশাপাশি তথ্যপ্রযুক্তি খাতেও বড় প্রবৃদ্ধি হয়েছে।</div>
            <p><strong>বিশেষজ্ঞদের মতামত</strong></p>
            <p>অর্থনীতিবিদরা মনে করছেন এই ধারা অব্যাহত থাকলে বৈদেশিক মুদ্রার রিজার্ভ দ্রুত শক্তিশালী হবে।</p>
            <p>"রপ্তানি বহুমুখীকরণ ও দক্ষ জনশক্তি তৈরিতে বিনিয়োগ বাড়ালে আগামী পাঁচ বছরে বাংলাদেশের অর্থনীতি নতুন উচ্চতায় পৌঁছাবে।"</p>
        `;

        const formatted = formatArticleHtmlForReadability(richHtml);
        const doc = new DOMParser().parseFromString(formatted, 'text/html');

        expect(doc.querySelectorAll('p').length).toBeGreaterThanOrEqual(3);
        expect(doc.querySelector('h3.article-subheading')?.textContent).toBe('বিশেষজ্ঞদের মতামত');
        expect(doc.querySelector('blockquote.article-pullquote')?.textContent).toContain('রপ্তানি বহুমুখীকরণ');
    });

    it('rejects archive calendar / datepicker widget payloads as non-prose boilerplate', async () => {
        const calendarText = `
            December 2026
            20132014201520162017201820192020202120222023202420252026
            29 30 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31
        `;
        expect(isFooterOrBoilerplate(calendarText)).toBe(true);

        const videoPageWithCalendarHtml = `
            <!doctype html>
            <html>
                <head><title>আনকাট ভিডিও - কালের কণ্ঠ</title></head>
                <body>
                    <main>
                        <div class="archive-calendar">
                            <ul><li><h3>December 2026</h3></li></ul>
                            <select>
                                <option>2013</option><option>2014</option><option>2015</option><option>2016</option>
                                <option>2017</option><option>2018</option><option>2019</option><option>2020</option>
                                <option>2021</option><option>2022</option><option>2023</option><option>2024</option>
                                <option>2025</option><option>2026</option>
                            </select>
                            <p>29 30 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31</p>
                        </div>
                    </main>
                </body>
            </html>
        `;
        const extracted = await extractArticleFromHtml(
            videoPageWithCalendarHtml,
            'https://www.kalerkantho.com/online/national/2026/12/02/12345',
            'kaler-kantho'
        );
        expect(extracted?.best).toBeNull();
    });

    it('self-learns unusual DOM selectors from removed widgets across 2 distinct articles and strips rotating banners while protecting real prose', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const art1 = `
            <article>
                <p>ঢাকায় আন্তর্জাতিক বাণিজ্য মেলায় প্রথম দিনেই দর্শনার্থীদের ব্যাপক ভিড় লক্ষ্য করা গেছে বলে আয়োজকরা জানিয়েছেন।</p>
                <div class="portal-promo-box p-4 flex"><span>বিজ্ঞাপন</span></div>
            </article>
        `;
        const art2 = `
            <article>
                <p>চট্টগ্রাম বন্দরে কনটেইনার হ্যান্ডলিং কার্যক্রম স্বাভাবিক গতিতে চলছে বলে বন্দর কর্তৃপক্ষ নিশ্চিত করেছে।</p>
                <div class="portal-promo-box p-4 flex"><span>Advertisement</span></div>
            </article>
        `;

        const obs1 = createEmptyCleanerObservation();
        cleanArticleDom(art1, { observations: obs1 });
        await recordCleanerObservations('adaptive-portal', 'https://adaptive.test/1', obs1);

        // Re-observing article 1 (or alternating 1 -> 1) must NOT prematurely learn the selector
        await recordCleanerObservations('adaptive-portal', 'https://adaptive.test/1', obs1);
        let profile = await getLearnedCleanerProfile('adaptive-portal');
        expect(profile.learnedSelectors.has('.portal-promo-box')).toBe(false);

        const obs2 = createEmptyCleanerObservation();
        cleanArticleDom(art2, { observations: obs2 });
        await recordCleanerObservations('adaptive-portal', 'https://adaptive.test/2', obs2);

        profile = await getLearnedCleanerProfile('adaptive-portal');
        expect(profile.learnedSelectors.has('.portal-promo-box')).toBe(true);
        // Generic utility classes must NEVER be learned
        expect(profile.learnedSelectors.has('.p-4')).toBe(false);
        expect(profile.learnedSelectors.has('.flex')).toBe(false);

        // Article 3 has brand-new rotating text inside `.portal-promo-box` that no static regex catches
        const art3 = `
            <article>
                <p>সিলেটে নতুন পর্যটন কেন্দ্র উদ্বোধন করেছেন সংশ্লিষ্ট মন্ত্রণালয়ের কর্মকর্তারা।</p>
                <div class="portal-promo-box">আমাদের বিশেষ অফার দেখতে আজই ক্লিক করুন!</div>
            </article>
        `;
        const cleaned3 = cleanArticleDom(art3, { learnedProfile: profile });
        expect(cleaned3).toContain('সিলেটে নতুন পর্যটন কেন্দ্র');
        expect(cleaned3).not.toContain('আমাদের বিশেষ অফার');
    });

    it('self-learns recurring in-body promo banner images and source-specific inline prefixes/suffixes across 3 distinct articles', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const bannerImg = 'https://cdn.portal.test/static/follow-whatsapp-banner.png';
        const makeArticle = (body: string, uniquePhoto: string) => `
            <article>
                <p>বিশেষ বুলেটিন: ${body} — পোর্টাল এক্সক্লুসিভ</p>
                <figure><img src="${uniquePhoto}" alt="News photo"></figure>
                <p><img src="${bannerImg}?v=1" alt="Banner"></p>
            </article>
        `;

        const samples = [
            makeArticle('রাজধানীতে শীতের তীব্রতা বাড়ায় জনজীবনে কিছুটা প্রভাব পড়েছে বলে আবহাওয়া অফিস জানিয়েছে।', 'https://cdn.portal.test/news/1.jpg'),
            makeArticle('দেশের রপ্তানি আয় চলতি মাসে উল্লেখযোগ্য হারে বৃদ্ধি পেয়েছে বলে বাণিজ্য মন্ত্রণালয় জানিয়েছে।', 'https://cdn.portal.test/news/2.jpg'),
            makeArticle('নতুন শিক্ষাবর্ষের পাঠ্যবই বিতরণ কার্যক্রম নির্ধারিত সময়েই শেষ হবে বলে কর্মকর্তারা জানান।', 'https://cdn.portal.test/news/3.jpg'),
        ];

        for (let i = 0; i < samples.length; i++) {
            const obs = createEmptyCleanerObservation();
            cleanArticleDom(samples[i], { observations: obs });
            await recordCleanerObservations('custom-desk-portal', `https://portal.test/art-${i + 1}`, obs);
        }

        const profile = await getLearnedCleanerProfile('custom-desk-portal');
        expect(profile.learnedMediaUrls.has('cdn.portal.test/static/follow-whatsapp-banner.png')).toBe(true);
        expect(profile.learnedMediaUrls.has('cdn.portal.test/news/1.jpg')).toBe(false);
        expect(profile.learnedPrefixes.has('বিশেষ বুলেটিন')).toBe(true);
        expect(profile.learnedSuffixes.has('পোর্টাল এক্সক্লুসিভ')).toBe(true);

        const art4 = makeArticle(
            'খুলনায় নতুন কৃষি গবেষণা কেন্দ্র স্থাপনের উদ্যোগ নেওয়া হয়েছে বলে সংশ্লিষ্ট সূত্র নিশ্চিত করেছে।',
            'https://cdn.portal.test/news/4.jpg'
        );
        const cleaned4 = cleanArticleDom(art4, { learnedProfile: profile });
        expect(cleaned4).toContain('খুলনায় নতুন কৃষি গবেষণা কেন্দ্র');
        expect(cleaned4).toContain('https://cdn.portal.test/news/4.jpg');
        expect(cleaned4).not.toContain('follow-whatsapp-banner.png');
        expect(cleaned4).not.toContain('বিশেষ বুলেটিন:');
        expect(cleaned4).not.toContain('পোর্টাল এক্সক্লুসিভ');
    });

    it('fast-promotes unusual suspect blocks after just 2 distinct articles and resists A->B->A double-counting', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const unusualEdge = 'সর্বশেষ আপডেট পেতে যুক্ত থাকুন';
        await recordCleanerObservations('fast-portal', 'art-A', { suspectBlockTexts: [unusualEdge] });
        await recordCleanerObservations('fast-portal', 'art-A', { suspectBlockTexts: [unusualEdge] });
        let profile = await getLearnedCleanerProfile('fast-portal');
        expect(profile.learnedHashes.has(hashArticleBlock(unusualEdge))).toBe(false);

        await recordCleanerObservations('fast-portal', 'art-B', { suspectBlockTexts: [unusualEdge] });
        profile = await getLearnedCleanerProfile('fast-portal');
        expect(profile.learnedHashes.has(hashArticleBlock(unusualEdge))).toBe(true);

        // Verify A->B->A does not reach count 3 for a normal 3-article threshold pattern (media_url)
        const banner = 'cdn.fast.test/promo.png';
        await recordCleanerObservations('fast-portal', 'art-A', { bodyMediaUrls: [banner] });
        await recordCleanerObservations('fast-portal', 'art-B', { bodyMediaUrls: [banner] });
        await recordCleanerObservations('fast-portal', 'art-A', { bodyMediaUrls: [banner] });
        profile = await getLearnedCleanerProfile('fast-portal');
        expect(profile.learnedMediaUrls.has(banner)).toBe(false);
    });

    it('decodes stray double-encoded HTML entities like &rsquo; without decoding < or >', () => {
        expect(decodeStrayHtmlEntities('এসেছি।&rsquo; তিনি বলেন &mdash; &ldquo;ভালো&rdquo;')).toBe(
            'এসেছি।’ তিনি বলেন — “ভালো”'
        );
        expect(decodeStrayHtmlEntities('It&#39;s &#x2019;ok&nbsp;now')).toBe("It's ’ok now");
        expect(decodeStrayHtmlEntities('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe(
            '&lt;script&gt;alert(1)&lt;/script&gt;'
        );

        const html = '<article><p>আমরা এখানে এসেছি।&amp;rsquo; এরপর তিনি কথা বলেন।</p></article>';
        const cleaned = cleanArticleDom(html);
        expect(cleaned).not.toContain('&rsquo;');
        expect(cleaned).toContain('এসেছি।’');
    });

    it('persists user-added cleaner patterns (source-specific and global) and applies them with safe word boundaries', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const addedSource = await addUserCleanerPattern('prothomalo', 'এক্সক্লুসিভ-ট্যাগ');
        expect(addedSource.ok).toBe(true);

        const addedGlobal = await addUserCleanerPattern('prothomalo', 'ad', { global: true });
        expect(addedGlobal.ok).toBe(true);

        const listed = await listUserCleanerPatterns('prothomalo');
        expect(listed.map((r) => r.patternValue)).toEqual(
            expect.arrayContaining(['এক্সক্লুসিভ-ট্যাগ', 'ad'])
        );

        const prothomProfile = await getLearnedCleanerProfile('prothomalo');
        expect(prothomProfile.userNoisePatterns.has('এক্সক্লুসিভ-ট্যাগ')).toBe(true);
        expect(prothomProfile.userNoisePatterns.has('ad')).toBe(true);

        // Other source inherits global pattern but not prothomalo-specific pattern
        const otherProfile = await getLearnedCleanerProfile('jugantor');
        expect(otherProfile.userNoisePatterns.has('এক্সক্লুসিভ-ট্যাগ')).toBe(false);
        expect(otherProfile.userNoisePatterns.has('ad')).toBe(true);

        // Boundary safety: 'ad' must not corrupt 'leader' or 'read'
        expect(stripUserNoiseFromString('The leader read an ad today.', prothomProfile.userNoisePatterns)).toBe(
            'The leader read an today.'
        );

        // Full DOM clean removes both inline and standalone user patterns
        const html = `
            <article>
                <p>এক্সক্লুসিভ-ট্যাগ</p>
                <p>রাজধানীতে নতুন মেট্রোরেল স্টেশন চালু হয়েছে। এক্সক্লুসিভ-ট্যাগ যাত্রীদের ভোগান্তি কমেছে।</p>
            </article>
        `;
        const cleaned = cleanArticleDom(html, { learnedProfile: prothomProfile });
        expect(cleaned).toContain('রাজধানীতে নতুন মেট্রোরেল স্টেশন চালু হয়েছে।');
        expect(cleaned).toContain('যাত্রীদের ভোগান্তি কমেছে।');
        expect(cleaned).not.toContain('এক্সক্লুসিভ-ট্যাগ');

        // Undo / remove restores it
        await removeUserCleanerPattern('prothomalo', 'এক্সক্লুসিভ-ট্যাগ');
        const afterUndo = await getLearnedCleanerProfile('prothomalo');
        expect(afterUndo.userNoisePatterns.has('এক্সক্লুসিভ-ট্যাগ')).toBe(false);
    });

    it('strips leading decorative arrows, standalone arrow blocks, and double-encoded arrow entities while keeping single mid-sentence arrows', () => {
        expect(
            stripLeadingDecorativeSymbols('→ → → বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।')
        ).toBe('বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।');

        // Single mid-sentence route arrow is preserved
        expect(stripLeadingDecorativeSymbols('ঢাকা → চট্টগ্রাম ট্রেন চলাচল স্বাভাবিক হয়েছে।')).toBe(
            'ঢাকা → চট্টগ্রাম ট্রেন চলাচল স্বাভাবিক হয়েছে।'
        );

        expect(classifyTextBlock('→ → →').isBoilerplate).toBe(true);
        expect(decodeStrayHtmlEntities('&rarr; &rarr; &rarr; শুরু')).toBe('→ → → শুরু');

        const html = `
            <article>
                <p>→ → →</p>
                <p><span>→</span><span>→</span><span>→</span> বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।</p>
                <p>&amp;rarr; &amp;rarr; &amp;rarr; তিনি প্রায়ই বাবাকে নিয়ে সামাজিক যোগাযোগমাধ্যমে পোস্ট করেন।</p>
                <p>আজ ঢাকা → চট্টগ্রাম রুটে নতুন ট্রেন চালু হয়েছে।</p>
                <p><strong>ঢাকা</strong> → চট্টগ্রাম রুটে যাত্রী বেড়েছে।</p>
            </article>
        `;
        const cleaned = cleanArticleDom(html);
        expect(cleaned).not.toContain('→ → →');
        expect(cleaned).not.toContain('&rarr;');
        expect(cleaned).toContain('বাবা-মায়ের প্রতি অভিনেতা চঞ্চল চৌধুরীর শ্রদ্ধা-ভালোবাসার কথা সবারই জানা।');
        expect(cleaned).toContain('তিনি প্রায়ই বাবাকে নিয়ে সামাজিক যোগাযোগমাধ্যমে পোস্ট করেন।');
        expect(cleaned).toContain('ঢাকা → চট্টগ্রাম রুটে নতুন ট্রেন চালু হয়েছে।');
        expect(cleaned).toContain('<strong>ঢাকা</strong> → চট্টগ্রাম রুটে যাত্রী বেড়েছে।');
    });

    it('strips generic leading non-prose runs while preserving quotes, brackets, currency, signed numbers, and handles', () => {
        expect(stripLeadingDecorativeSymbols('>>> ব্রেকিং খবর এসেছে।')).toBe('ব্রেকিং খবর এসেছে।');
        expect(stripLeadingDecorativeSymbols('*** গুরুত্বপূর্ণ আপডেট।')).toBe('গুরুত্বপূর্ণ আপডেট।');
        expect(stripLeadingDecorativeSymbols('● ● ঢাকায় বৃষ্টি শুরু।')).toBe('ঢাকায় বৃষ্টি শুরু।');
        expect(stripLeadingDecorativeSymbols('❖ আজকের প্রধান সংবাদ।')).toBe('আজকের প্রধান সংবাদ।');
        expect(stripLeadingDecorativeSymbols('\uE901 আজকের প্রতিবেদন।')).toBe('আজকের প্রতিবেদন।');
        expect(stripLeadingDecorativeSymbols('| আজকের খবর।')).toBe('আজকের খবর।');

        // Legitimate openers must remain untouched
        expect(stripLeadingDecorativeSymbols('-5% কমেছে মূল্যস্ফীতি।')).toBe('-5% কমেছে মূল্যস্ফীতি।');
        expect(stripLeadingDecorativeSymbols('+10% বেড়েছে রপ্তানি।')).toBe('+10% বেড়েছে রপ্তানি।');
        expect(stripLeadingDecorativeSymbols('“আমি আসব,” বললেন তিনি।')).toBe('“আমি আসব,” বললেন তিনি।');
        expect(stripLeadingDecorativeSymbols('(ইউএনবি) আজ বৈঠক হয়েছে।')).toBe('(ইউএনবি) আজ বৈঠক হয়েছে।');
        expect(stripLeadingDecorativeSymbols('৳৫০০ কোটি বরাদ্দ দেওয়া হয়েছে।')).toBe('৳৫০০ কোটি বরাদ্দ দেওয়া হয়েছে।');
        expect(stripLeadingDecorativeSymbols('@user এর পোস্টটি ভাইরাল হয়েছে।')).toBe('@user এর পোস্টটি ভাইরাল হয়েছে।');
    });

    it('self-learns short leading symbol artifacts across 2 distinct articles and arrow-delimited prefixes across 3 distinct articles', async () => {
        await setupTestDatabase();
        clearLearnedBoilerplateCache();

        const art1 = `
            <article>
                <p>❖ রাজধানীতে শীতের তীব্রতা বাড়ায় জনজীবনে প্রভাব পড়েছে বলে আবহাওয়া অফিস জানিয়েছে।</p>
            </article>
        `;
        const art2 = `
            <article>
                <p>❖ দেশের রপ্তানি আয় চলতি মাসে উল্লেখযোগ্য হারে বৃদ্ধি পেয়েছে বলে বাণিজ্য মন্ত্রণালয় জানিয়েছে।</p>
            </article>
        `;

        // Extract observations before cleaning (same flow as cleanArticleDom)
        const doc1 = new DOMParser().parseFromString(art1, 'text/html');
        expect(extractLeadingSymbolCandidates(doc1.body)).toContain('❖');

        const obs1 = createEmptyCleanerObservation();
        cleanArticleDom(art1, { observations: obs1 });
        expect(obs1.leadingSymbolCandidates).toContain('❖');

        // Re-observing the same article must NOT prematurely promote `❖`
        await recordCleanerObservations('symbol-portal', 'sym-1', obs1);
        await recordCleanerObservations('symbol-portal', 'sym-1', obs1);
        let profile = await getLearnedCleanerProfile('symbol-portal');
        expect(profile.learnedLeadingSymbols.has('❖')).toBe(false);

        // Second distinct article promotes `❖` automatically (no 12-char limit!)
        const obs2 = createEmptyCleanerObservation();
        cleanArticleDom(art2, { observations: obs2 });
        await recordCleanerObservations('symbol-portal', 'sym-2', obs2);
        profile = await getLearnedCleanerProfile('symbol-portal');
        expect(profile.learnedLeadingSymbols.has('❖')).toBe(true);

        // Arrow/chevron-delimited leading word prefix self-learns across 3 distinct articles
        const makePrefixed = (body: string) => `<article><p>রাইজিংবিডি » ${body}</p></article>`;
        const samples = [
            makePrefixed('খুলনায় নতুন কৃষি গবেষণা কেন্দ্র স্থাপনের উদ্যোগ নেওয়া হয়েছে বলে সূত্র জানিয়েছে।'),
            makePrefixed('সিলেটে পর্যটন খাতে নতুন বিনিয়োগ বাড়ছে বলে সংশ্লিষ্ট কর্মকর্তারা জানিয়েছেন।'),
            makePrefixed('চট্টগ্রামে বন্দর কার্যক্রম স্বাভাবিক গতিতে চলছে বলে কর্তৃপক্ষ নিশ্চিত করেছে।'),
        ];
        for (let i = 0; i < samples.length; i++) {
            const obs = createEmptyCleanerObservation();
            cleanArticleDom(samples[i], { observations: obs });
            await recordCleanerObservations('delim-portal', `delim-${i + 1}`, obs);
        }
        const delimProfile = await getLearnedCleanerProfile('delim-portal');
        expect(delimProfile.learnedPrefixes.has('রাইজিংবিডি')).toBe(true);

        const cleanedNext = cleanArticleDom(
            makePrefixed('রাজশাহীতে নতুন শিক্ষাপ্রতিষ্ঠান উদ্বোধন করা হয়েছে বলে মন্ত্রণালয় জানিয়েছে।'),
            { learnedProfile: delimProfile }
        );
        expect(cleanedNext).not.toContain('রাইজিংবিডি »');
        expect(cleanedNext).toContain('রাজশাহীতে নতুন শিক্ষাপ্রতিষ্ঠান উদ্বোধন করা হয়েছে বলে মন্ত্রণালয় জানিয়েছে।');

        // Normal Bangla news opening words without delimiters must NEVER be learned as prefixes
        const plainSamples = [
            '<article><p>রাজধানীতে আজ সকাল থেকে বৃষ্টি শুরু হয়েছে এবং যানবাহন চলাচল কিছুটা ধীর।</p></article>',
            '<article><p>রাজধানীতে নতুন মেট্রোরেল স্টেশন চালু হওয়ায় যাত্রীদের যাতায়াত সহজ হয়েছে।</p></article>',
            '<article><p>রাজধানীতে বায়ুদূষণ রোধে বিশেষ অভিযান শুরু করেছে পরিবেশ অধিদপ্তর।</p></article>',
        ];
        for (let i = 0; i < plainSamples.length; i++) {
            const obs = createEmptyCleanerObservation();
            cleanArticleDom(plainSamples[i], { observations: obs });
            await recordCleanerObservations('plain-portal', `plain-${i + 1}`, obs);
        }
        const plainProfile = await getLearnedCleanerProfile('plain-portal');
        expect(plainProfile.learnedPrefixes.size).toBe(0);
        expect(plainProfile.learnedLeadingSymbols.size).toBe(0);
    });
});
