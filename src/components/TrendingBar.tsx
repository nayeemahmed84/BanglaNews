import { TrendingUp, Tag, User, Building2, MapPin, Flame } from 'lucide-react';
import type { EntityType, TrendingEntity } from '../utils/banglaNer';
import './TrendingBar.css';

interface TrendingBarProps {
    topics?: string[];
    entities?: TrendingEntity[];
    onTopicClick: (topic: string) => void;
}

function renderEntityIcon(type?: EntityType) {
    switch (type) {
        case 'person':
            return <User size={12} />;
        case 'org':
            return <Building2 size={12} />;
        case 'location':
            return <MapPin size={12} />;
        case 'event':
            return <Flame size={12} />;
        default:
            return <Tag size={12} />;
    }
}

const TrendingBar = ({ topics, entities, onTopicClick }: TrendingBarProps) => {
    const items: Array<{ text: string; type?: EntityType }> =
        entities && entities.length > 0
            ? entities
            : (topics || []).map((text) => ({ text }));

    if (items.length === 0) return null;

    return (
        <div className="trending-bar fade-in">
            <div className="container trending-content">
                <div className="trending-label">
                    <TrendingUp size={16} className="trending-icon" />
                    <span>আলোচিত:</span>
                </div>
                <div className="trending-tags">
                    {items.map((item, index) => (
                        <button
                            key={`${item.text}-${index}`}
                            type="button"
                            className={`trending-tag ${item.type ? `trending-tag--${item.type}` : ''}`}
                            onClick={() => onTopicClick(item.text)}
                        >
                            {renderEntityIcon(item.type)}
                            {item.text}
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default TrendingBar;
