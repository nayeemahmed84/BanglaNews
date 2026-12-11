/**
 * Curated Bangla <-> English <-> Banglish News Concept Bridge & Category Prototypes.
 * Maps equivalent terms across Bengali script, English, and common transliterations
 * to shared canonical concept keys so zero-download local embeddings support true
 * cross-lingual search, clustering, personalization, and zero-shot categorization.
 */

export interface ConceptGroup {
    id: string;
    terms: readonly string[];
}

export const BILINGUAL_CONCEPT_GROUPS: readonly ConceptGroup[] = [
    // Governance, Politics & Law
    { id: 'c_election', terms: ['নির্বাচন', 'ভোট', 'ইসি', 'ব্যালট', 'election', 'vote', 'voting', 'ballot', 'poll', 'polls', 'nirbachon'] },
    { id: 'c_government', terms: ['সরকার', 'উপদেষ্টা', 'মন্ত্রিপরিষদ', 'সচিবালয়', 'প্রশাসন', 'government', 'cabinet', 'ministry', 'administration', 'adviser', 'sorkar'] },
    { id: 'c_parliament', terms: ['সংসদ', 'অধিবেশন', 'বিল', 'আইন', 'সংবিধান', 'parliament', 'constitution', 'legislation', 'law', 'bill', 'songshod'] },
    { id: 'c_protest', terms: ['আন্দোলন', 'বিক্ষোভ', 'মিছিল', 'সমাবেশ', 'হরতাল', 'অবরোধ', 'ধর্মঘট', 'protest', 'rally', 'demonstration', 'strike', 'blockade', 'andolon'] },
    { id: 'c_court', terms: ['আদালত', 'হাইকোর্ট', 'সুপ্রিম', 'বিচার', 'রায়', 'মামলা', 'জামিন', 'রিমান্ড', 'court', 'supreme', 'verdict', 'bail', 'trial', 'judge', 'lawsuit', 'adalot'] },
    { id: 'c_police_arrest', terms: ['পুলিশ', 'র‍্যাব', 'গ্রেপ্তার', 'গ্রেফতার', 'আটক', 'অভিযান', 'তদন্ত', 'police', 'arrest', 'detained', 'raid', 'investigation', 'custody'] },
    { id: 'c_corruption', terms: ['দুর্নীতি', 'দুদক', 'ঘুষ', 'অর্থপাচার', 'পাচার', 'আত্মসাৎ', 'corruption', 'bribery', 'graft', 'laundering', 'embezzlement', 'durniti'] },
    { id: 'c_diplomacy', terms: ['কূটনীতি', 'দূতাবাস', 'রাষ্ট্রদূত', 'পররাষ্ট্র', 'চুক্তি', 'সমঝোতা', 'diplomacy', 'embassy', 'ambassador', 'foreign', 'treaty', 'bilateral'] },
    { id: 'c_border', terms: ['সীমান্ত', 'বিজিবি', 'বিএসএফ', 'অনুপ্রবেশ', 'border', 'bgb', 'bsf', 'frontier'] },
    { id: 'c_military', terms: ['সেনাবাহিনী', 'সামরিক', 'প্রতিরক্ষা', 'নৌবাহিনী', 'বিমানবাহিনী', 'army', 'military', 'defense', 'navy', 'airforce'] },
    { id: 'c_refugee', terms: ['রোহিঙ্গা', 'শরণার্থী', 'আশ্রয়শিবির', 'কক্সবাজার', 'rohingya', 'refugee', 'refugees', 'camp'] },

    // Economy, Finance & Markets
    { id: 'c_inflation', terms: ['মুদ্রাস্ফীতি', 'মূল্যস্ফীতি', 'দ্রব্যমূল্য', 'দাম', 'নিত্যপণ্য', 'বাজারদর', 'inflation', 'prices', 'price', 'cost', 'expensive', 'commodity', 'bajar'] },
    { id: 'c_bank', terms: ['ব্যাংক', 'রিজার্ভ', 'ঋণ', 'সুদ', 'খেলাপি', 'তারল্য', 'bank', 'banking', 'reserve', 'loan', 'interest', 'default', 'liquidity'] },
    { id: 'c_stock', terms: ['শেয়ারবাজার', 'পুঁজিবাজার', 'ডিএসই', 'সূচক', 'বিনিয়োগ', 'stock', 'stocks', 'market', 'dse', 'shares', 'investor', 'investment'] },
    { id: 'c_currency', terms: ['ডলার', 'টাকা', 'বৈদেশিক', 'মুদ্রা', 'রেমিট্যান্স', 'প্রবাসী', 'dollar', 'taka', 'currency', 'forex', 'remittance', 'exchange'] },
    { id: 'c_budget_tax', terms: ['বাজেট', 'রাজস্ব', 'কর', 'ভ্যাট', 'এনবিআর', 'শুল্ক', 'budget', 'tax', 'vat', 'revenue', 'tariff', 'nbr', 'customs'] },
    { id: 'c_garments', terms: ['পোশাক', 'গার্মেন্টস', 'রপ্তানি', 'আমদানি', 'বাণিজ্য', 'কারখানা', 'শ্রমিক', 'garment', 'rmg', 'export', 'import', 'trade', 'factory', 'apparel', 'textile'] },
    { id: 'c_energy_power', terms: ['বিদ্যুৎ', 'লোডশেডিং', 'গ্যাস', 'জ্বালানি', 'তেল', 'এলএনজি', 'নবায়নযোগ্য', 'electricity', 'power', 'loadshedding', 'gas', 'fuel', 'oil', 'energy', 'lng', 'solar'] },
    { id: 'c_agriculture', terms: ['কৃষি', 'ধান', 'চাল', 'কৃষক', 'ফসল', 'সার', 'সবজি', 'পেঁয়াজ', 'আলু', 'agriculture', 'rice', 'paddy', 'farmer', 'crop', 'harvest', 'fertilizer', 'onion'] },
    { id: 'c_gold_silver', terms: ['স্বর্ণ', 'সোনা', 'বাজুস', 'ভরি', 'gold', 'bullion', 'jewellery'] },

    // Bangladesh Regions & Cities (for cross-lingual location matching)
    { id: 'c_dhaka', terms: ['ঢাকা', 'রাজধানী', 'dhaka', 'capital'] },
    { id: 'c_sylhet', terms: ['সিলেট', 'সুনামগঞ্জ', 'sylhet', 'sunamganj'] },
    { id: 'c_chattogram', terms: ['চট্টগ্রাম', 'কক্সবাজার', 'chattogram', 'chittagong', 'coxsbazar'] },
    { id: 'c_khulna_rajshahi', terms: ['খুলনা', 'রাজশাহী', 'বরিশাল', 'রংপুর', 'khulna', 'rajshahi', 'barishal', 'rangpur'] },

    // Disasters, Weather & Environment
    { id: 'c_flood', terms: ['বন্যা', 'প্লাবন', 'জলাবদ্ধতা', 'নদী', 'বাঁধ', 'পানি', 'বৃষ্টি', 'বর্ষণ', 'flood', 'flooding', 'waterlogging', 'rain', 'rainfall', 'monsoon', 'river', 'bonna'] },
    { id: 'c_cyclone', terms: ['ঘূর্ণিঝড়', 'নিম্নচাপ', 'কালবৈশাখী', 'ঝড়', 'সতর্কতা', 'বন্দর', 'cyclone', 'storm', 'depression', 'typhoon', 'weather', 'ghurnijhor'] },
    { id: 'c_heatwave', terms: ['তাপপ্রবাহ', 'গরম', 'তাপমাত্রা', 'আবহাওয়া', 'শৈত্যপ্রবাহ', 'শীত', 'heatwave', 'temperature', 'weather', 'coldwave', 'winter', 'summer'] },
    { id: 'c_earthquake', terms: ['ভূমিকম্প', 'কম্পন', 'রিখটার', 'earthquake', 'tremor', 'seismic', 'richter'] },
    { id: 'c_fire', terms: ['আগুন', 'অগ্নিকাণ্ড', 'অগ্নিকান্ড', 'ফায়ার', 'দগ্ধ', 'বিস্ফোরণ', 'fire', 'blaze', 'inferno', 'explosion', 'blast', 'burnt'] },
    { id: 'c_climate', terms: ['জলবায়ু', 'পরিবেশ', 'দূষণ', 'বায়ুদূষণ', 'বনায়ন', 'সুন্দরবন', 'climate', 'environment', 'pollution', 'air', 'aqi', 'sundarbans'] },

    // Transport & Infrastructure
    { id: 'c_metro_rail', terms: ['মেট্রোরেল', 'রেল', 'ট্রেন', 'স্টেশন', 'রেলওয়ে', 'metro', 'metrorail', 'rail', 'train', 'railway', 'station'] },
    { id: 'c_road_accident', terms: ['দুর্ঘটনা', 'সড়ক', 'মহাসড়ক', 'বাস', 'ট্রাক', 'যানজট', 'accident', 'crash', 'collision', 'highway', 'traffic', 'bus', 'truck', 'road'] },
    { id: 'c_aviation', terms: ['বিমান', 'ফ্লাইট', 'বিমানবন্দর', 'এয়ারলাইন্স', 'flight', 'airport', 'aviation', 'airline', 'aircraft'] },
    { id: 'c_bridge_port', terms: ['সেতু', 'পদ্মা', 'বন্দর', 'চট্টগ্রাম', 'মোংলা', 'মাতারবাড়ী', 'bridge', 'padma', 'port', 'chattogram', 'seaport', 'expressway'] },

    // Sports
    { id: 'c_cricket', terms: ['ক্রিকেট', 'বিসিবি', 'টাইগার', 'টেস্ট', 'ওয়ানডে', 'টিটোয়েন্টি', 'বিপিএল', 'আইপিএল', 'উইকেট', 'সেঞ্চুরি', 'ব্যাটিং', 'বোলিং', 'cricket', 'bcb', 'tigers', 'odi', 't20', 'bpl', 'ipl', 'wicket', 'century', 'innings', 'icc'] },
    { id: 'c_football', terms: ['ফুটবল', 'ফিফা', 'গোল', 'লিগ', 'বাফুফে', 'মেসি', 'রোনালদো', 'football', 'soccer', 'fifa', 'goal', 'league', 'messi', 'ronaldo', 'uefa'] },
    { id: 'c_worldcup', terms: ['বিশ্বকাপ', 'টুর্নামেন্ট', 'চ্যাম্পিয়ন', 'ফাইনাল', 'সেমিফাইনাল', 'পদক', 'অলিম্পিক', 'worldcup', 'tournament', 'champion', 'final', 'semifinal', 'medal', 'olympic'] },

    // Health & Medicine
    { id: 'c_dengue', terms: ['ডেঙ্গু', 'এডিস', 'মশা', 'জ্বর', 'চিকুনগুনিয়া', 'dengue', 'aedes', 'mosquito', 'fever', 'malaria'] },
    { id: 'c_hospital_health', terms: ['হাসপাতাল', 'চিকিৎসা', 'ডাক্তার', 'রোগী', 'স্বাস্থ্য', 'ওষুধ', 'টিকা', 'ভ্যাকসিন', 'ভাইরাস', 'hospital', 'medical', 'doctor', 'patient', 'health', 'medicine', 'vaccine', 'virus', 'clinic'] },

    // Technology & Science
    { id: 'c_ai_tech', terms: ['এআই', 'কৃত্রিম', 'বুদ্ধিমত্তা', 'চ্যাটজিপিটি', 'জেমিনি', 'প্রযুক্তি', 'সফটওয়্যার', 'রোবট', 'artificial', 'intelligence', 'openai', 'gemini', 'chatgpt', 'claude', 'technology', 'software', 'robot', 'llm'] },
    { id: 'c_telecom_internet', terms: ['ইন্টারনেট', 'স্টারলিংক', 'বিটিআরসি', 'মোবাইল', 'স্মার্টফোন', 'সিম', 'সাইবার', 'হ্যাক', 'internet', 'starlink', 'btrc', 'smartphone', 'mobile', 'telecom', 'cyber', 'hack', '5g'] },
    { id: 'c_space_science', terms: ['মহাকাশ', 'নাসা', 'স্যাটেলাইট', 'গবেষণা', 'বিজ্ঞান', 'বিজ্ঞানী', 'space', 'nasa', 'satellite', 'research', 'science', 'scientist'] },

    // Education
    { id: 'c_education', terms: ['শিক্ষা', 'বিশ্ববিদ্যালয়', 'পরীক্ষা', 'ফল', 'এইচএসসি', 'এসএসসি', 'ভর্তি', 'শিক্ষার্থী', 'শিক্ষক', 'ক্যাম্পাস', 'education', 'university', 'exam', 'result', 'hsc', 'ssc', 'student', 'teacher', 'campus', 'school'] },

    // Geopolitics & World
    { id: 'c_middle_east', terms: ['ফিলিস্তিন', 'গাজা', 'ইসরায়েল', 'ইসরাইল', 'ইরান', 'লেবানন', 'মধ্যপ্রাচ্য', 'যুদ্ধবিরতি', 'palestine', 'gaza', 'israel', 'iran', 'lebanon', 'ceasefire', 'middleeast'] },
    { id: 'c_ukraine_russia', terms: ['ইউক্রেন', 'রাশিয়া', 'পুতিন', 'মস্কো', 'ন্যাটো', 'ukraine', 'russia', 'putin', 'moscow', 'nato'] },
    { id: 'c_usa', terms: ['যুক্তরাষ্ট্র', 'আমেরিকা', 'মার্কিন', 'ওয়াশিংটন', 'হোয়াইট', 'ট্রাম্প', 'usa', 'america', 'american', 'washington', 'trump', 'pentagon'] },
    { id: 'c_india', terms: ['ভারত', 'দিল্লি', 'কলকাতা', 'পশ্চিমবঙ্গ', 'মোদি', 'india', 'indian', 'delhi', 'kolkata', 'modi'] },
    { id: 'c_china_asia', terms: ['চীন', 'বেইজিং', 'জাপান', 'পাকিস্তান', 'মিয়ানমার', 'china', 'beijing', 'japan', 'pakistan', 'myanmar'] },
    { id: 'c_un_global', terms: ['জাতিসংঘ', 'বিশ্বব্যাংক', 'আইএমএফ', 'ইউরোপীয়', 'সম্মেলন', 'united', 'nations', 'worldbank', 'imf', 'eu', 'summit', 'unicef'] },

    // Entertainment & Culture
    { id: 'c_cinema_tv', terms: ['সিনেমা', 'চলচ্চিত্র', 'নাটক', 'ওটিটি', 'অভিনেতা', 'অভিনেত্রী', 'পরিচালক', 'বলিউড', 'ঢালিউড', 'হলিউড', 'cinema', 'movie', 'film', 'drama', 'actor', 'actress', 'director', 'bollywood', 'dhallywood', 'hollywood', 'netflix'] },
    { id: 'c_music_culture', terms: ['গান', 'সংগীত', 'কনসার্ট', 'বইমেলা', 'সাহিত্য', 'কবিতা', 'পুরস্কার', 'music', 'song', 'concert', 'bookfair', 'literature', 'award', 'festival'] },

    // Lifestyle & Food
    { id: 'c_lifestyle', terms: ['ভ্রমণ', 'পর্যটন', 'রেসিপি', 'রান্না', 'খাবার', 'ফ্যাশন', 'রূপচর্চা', 'ফিটনেস', 'ব্যায়াম', 'travel', 'tourism', 'recipe', 'cooking', 'food', 'fashion', 'fitness', 'wellness'] },

    // Crime & Safety
    { id: 'c_crime', terms: ['হত্যা', 'খুন', 'নিহত', 'আহত', 'ডাকাতি', 'ছিনতাই', 'চুরি', 'মাদক', 'অপহরণ', 'murder', 'killed', 'killing', 'injured', 'robbery', 'theft', 'drugs', 'kidnap', 'crime'] },
];

/** Category prototype descriptions (bilingual) used for zero-shot semantic auto-categorization. */
export const CATEGORY_PROTOTYPES: Readonly<Record<string, string>> = Object.freeze({
    Politics:
        'রাজনীতি নির্বাচন ভোট সরকার সংসদ উপদেষ্টা মন্ত্রিপরিষদ বিএনপি জামায়াত আওয়ামী লীগ আন্দোলন বিক্ষোভ আদালত হাইকোর্ট নির্বাচন কমিশন রাজনীতিবিদ politics election government parliament protest constitution',
    Sports:
        'খেলা ক্রিকেট ফুটবল বিসিবি টাইগার টেস্ট ওয়ানডে টিটোয়েন্টি বিপিএল আইপিএল বিশ্বকাপ গোল উইকেট সেঞ্চুরি ফিফা অলিম্পিক টুর্নামেন্ট sports cricket football match tournament worldcup goal wicket',
    Entertainment:
        'বিনোদন সিনেমা চলচ্চিত্র নাটক ওটিটি অভিনেতা অভিনেত্রী পরিচালক গান সংগীত কনসার্ট ঢালিউড বলিউড হলিউড সেলিব্রিটি entertainment cinema movie film drama actor actress music concert',
    Business:
        'অর্থনীতি ব্যবসা বাণিজ্য ব্যাংক বাংলাদেশ ব্যাংক শেয়ারবাজার পুঁজিবাজার বাজেট কর ভ্যাট মুদ্রাস্ফীতি দ্রব্যমূল্য ডলার রেমিট্যান্স গার্মেন্টস রপ্তানি আমদানি বিনিয়োগ স্বর্ণ economy business bank stock market inflation budget export remittance',
    Technology:
        'প্রযুক্তি এআই কৃত্রিম বুদ্ধিমত্তা স্মার্টফোন মোবাইল ইন্টারনেট স্টারলিংক কম্পিউটার সফটওয়্যার অ্যাপ সাইবার নিরাপত্তা রোবট মহাকাশ নাসা গ্যাজেট technology artificial intelligence smartphone internet software cyber space startup',
    Health:
        'স্বাস্থ্য চিকিৎসা হাসপাতাল ডাক্তার রোগী ডেঙ্গু এডিস মশা জ্বর ওষুধ টিকা ভ্যাকসিন ভাইরাস ক্যান্সার ডায়াবেটিস পুষ্টি মানসিক স্বাস্থ্য health medical hospital doctor dengue vaccine medicine disease virus',
    World:
        'আন্তর্জাতিক বিশ্ব কূটনীতি জাতিসংঘ যুক্তরাষ্ট্র ভারত চীন রাশিয়া ইউক্রেন ফিলিস্তিন গাজা ইসরায়েল ইরান ইউরোপ মধ্যপ্রাচ্য যুদ্ধবিরতি প্রবাসী international world diplomacy united nations usa india china russia ukraine gaza israel',
    Lifestyle:
        'লাইফস্টাইল ভ্রমণ পর্যটন রেসিপি রান্না খাবার ফ্যাশন পোশাক রূপচর্চা ফিটনেস ব্যায়াম সম্পর্ক ঘর সাজানো বইমেলা সাহিত্য lifestyle travel tourism recipe food fashion wellness fitness culture',
});

// Build inverted lookup map once at module init (O(1) per token)
const TERM_TO_CONCEPTS = new Map<string, string[]>();

for (const group of BILINGUAL_CONCEPT_GROUPS) {
    for (const term of group.terms) {
        const key = term.normalize('NFC').toLowerCase();
        const existing = TERM_TO_CONCEPTS.get(key);
        if (existing) {
            if (!existing.includes(group.id)) existing.push(group.id);
        } else {
            TERM_TO_CONCEPTS.set(key, [group.id]);
        }
    }
}

export function lookupConceptsForToken(normalizedToken: string): readonly string[] {
    if (!normalizedToken) return [];
    const direct = TERM_TO_CONCEPTS.get(normalizedToken);
    if (direct) return direct;
    // Light prefix match for inflected English plurals/verbs (e.g., elections -> election)
    if (normalizedToken.length >= 5 && /^[a-z]+$/.test(normalizedToken)) {
        for (const suffix of ['ies', 'ing', 'ed', 'es', 's']) {
            if (normalizedToken.endsWith(suffix) && normalizedToken.length - suffix.length >= 4) {
                const stem = suffix === 'ies'
                    ? `${normalizedToken.slice(0, -3)}y`
                    : normalizedToken.slice(0, -suffix.length);
                const hit = TERM_TO_CONCEPTS.get(stem);
                if (hit) return hit;
            }
        }
    }
    return [];
}
