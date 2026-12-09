import { B } from '../b/B';

export const A = () => <B />;
export const pages = import.meta.glob('../b/*.tsx');
