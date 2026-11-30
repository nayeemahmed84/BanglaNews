import { getCategoryLabel } from './categories';

/**
 * Builds a concise shareable digest payload containing edition title/date
 * and headline/source/link pairs (never full scraped article bodies).
 */
export const buildDigestSharePayload = (digestData, dateLabel) => {
    const title = `বাংলা সংবাদ — দৈনিক সংকলন (${dateLabel})`;
    const lines = [title, ''];

    digestData.forEach((group) => {
        lines.push(`【${getCategoryLabel(group.category)}】`);
        group.articles.forEach((article, idx) => {
            const sourcePart = article.source ? ` (${article.source})` : '';
            lines.push(`${idx + 1}. ${article.title}${sourcePart}`);
            if (article.link) {
                lines.push(`   ${article.link}`);
            }
        });
        lines.push('');
    });

    return {
        title,
        text: lines.join('\n').trim()
    };
};
