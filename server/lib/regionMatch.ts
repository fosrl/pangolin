import { REGIONS } from "@server/db/regions";

/**
 * Whether an ISO 3166 alpha-2 country code is in a region or subregion from
 * REGIONS (UN M49 codes, e.g. "150" Europe, "155" Western Europe).
 */
export function isCountryInRegion(
    countryCode: string | undefined,
    regionCode: string
): boolean {
    if (!countryCode) {
        return false;
    }

    const upperCode = countryCode.toUpperCase();

    for (const region of REGIONS) {
        // A top-level region (continent) covers all of its subregions
        if (region.id === regionCode) {
            return region.includes.some((subregion) =>
                subregion.countries.includes(upperCode)
            );
        }

        for (const subregion of region.includes) {
            if (subregion.id === regionCode) {
                return subregion.countries.includes(upperCode);
            }
        }
    }

    return false;
}
