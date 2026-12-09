export const isPreview = import.meta.env.SCOUT_BUILD_IDENTITY !== 'production';

export function storageName(classicName: string): string {
  return isPreview ? `sx-preview-${classicName}` : classicName;
}
