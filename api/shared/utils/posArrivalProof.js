/** Arrival filled by an admin has a photo but no GPS. */
export const ADMIN_ARRIVAL_LOCATION = 'Diisi admin';

export function hasArrivalProof(row) {
  if (!row?.arrival_photo_path) return false;
  const hasGps = row.arrival_latitude != null && row.arrival_longitude != null;
  return hasGps || row.arrival_location_name === ADMIN_ARRIVAL_LOCATION;
}
