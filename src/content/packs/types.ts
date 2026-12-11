export type AdminUnitKind = 'markaz' | 'city' | 'district';

export type EgyptRegionId =
  | 'delta'
  | 'canal_sinai'
  | 'greater_cairo'
  | 'upper_egypt'
  | 'frontier';

export interface AdminCenter {
  id: string;
  nameAr: string;
  kind: AdminUnitKind;
  lat: number;
  lng: number;
  isCapital: boolean;
  sourceAdm2Names: string[];
}

export interface GovernorateEntry {
  id: string;
  isoCode: string;
  nameAr: string;
  regionId: EgyptRegionId | string;
  capitalId: string;
  neighbors: string[];
  centers: AdminCenter[];
}

export interface PackCentersMetadata {
  sourceName: string;
  sourceUrl: string;
  generatedAt: string;
  governorateCount: number;
  totalCenters: number;
  notes?: string[];
}

export interface PackCentersData {
  packId: string;
  version: string;
  metadata: PackCentersMetadata;
  governorates: GovernorateEntry[];
}

export type PackStatus = 'active' | 'locked';

export interface PackDefinition {
  id: string;
  nameAr: string;
  subtitleAr: string;
  status: PackStatus;
  regionCount?: number;
  adm1Path?: string;
  centersPath?: string;
  previewBadgeAr?: string;
}

export interface GeoJsonPosition extends Array<number> {
  0: number;
  1: number;
}

export type GeoJsonRing = [number, number][];

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: GeoJsonRing[];
}

export interface GeoJsonMultiPolygon {
  type: 'MultiPolygon';
  coordinates: GeoJsonRing[][];
}

export type GeoJsonGeometry = GeoJsonPolygon | GeoJsonMultiPolygon;

export interface Adm1FeatureProperties {
  id: string;
  iso_like_code?: string;
  name_ar: string;
  name_en?: string;
  region?: string;
}

export interface Adm1Feature {
  type: 'Feature';
  id?: string;
  properties: Adm1FeatureProperties;
  geometry: GeoJsonGeometry;
}

export interface Adm1FeatureCollection {
  type: 'FeatureCollection';
  features: Adm1Feature[];
}
