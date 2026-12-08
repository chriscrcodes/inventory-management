"""Baked cargo routes between sites, as lists of (lat, lng) waypoints.

Schematic, not navigational: they are meant to read right on a dotted globe (ships stay on
water, trucks on land). Planes need no waypoints: the client draws a raised great circle.
Routes are stored once per unordered pair and reversed on demand.

Checked with client/scripts/check-routes.mjs against the globe's 1-degree land mask: the only
samples it still flags are the narrow Singapore/Malacca, Bab-el-Mandeb and Gibraltar straits,
which a 1-degree mask cannot represent (ships really do pass through them).
"""
from typing import Dict, FrozenSet, List, Tuple

LatLng = Tuple[float, float]

# Sea lanes between the port sites: sf, lon, tyo, sz
_SZ_TYO: List[LatLng] = [
    (22.64, 113.81), (21.9, 114.8), (21.2, 118.0), (21.0, 121.8), (24.0, 126.0), (28.5, 130.0),
    (30.0, 131.5), (33.3, 137.6), (34.5, 139.9), (35.3, 139.85), (35.55, 139.78),
]
_SZ_LON: List[LatLng] = [  # Malacca, Indian Ocean, Gulf of Aden, Red Sea, Suez, Mediterranean, Gibraltar, Channel
    (22.64, 113.81), (18.0, 111.5), (10.0, 109.8), (3.0, 106.5), (1.2, 104.2), (2.6, 101.2), (5.8, 97.5),
    (6.8, 93.0), (5.0, 82.0), (5.5, 75.0), (8.0, 65.0), (11.5, 54.5), (12.6, 51.8), (12.2, 47.0), (12.7, 43.3),
    (14.5, 42.5), (20.0, 38.4), (27.5, 34.1),
    (29.95, 32.55), (31.3, 32.3), (33.5, 28.0), (35.6, 18.0), (37.5, 10.0), (38.0, 3.0), (36.5, -2.5),
    (36.0, -5.6), (37.0, -9.6),
    (43.5, -9.9), (48.6, -5.6), (50.0, -2.0), (50.9, 1.6), (51.5, 0.7), (51.5, -0.35),
]
_SZ_SF: List[LatLng] = [  # across the north Pacific
    (22.64, 113.81), (21.0, 116.5), (20.8, 121.8), (24.0, 130.0), (32.0, 150.0), (41.0, 170.0),
    (46.0, -170.0), (45.0, -150.0), (40.0, -130.0), (37.8, -122.7), (37.62, -122.38),
]
_TYO_SF: List[LatLng] = [
    (35.55, 139.78), (35.3, 139.85), (34.5, 140.2), (38.0, 155.0), (43.0, 175.0), (47.0, -170.0),
    (45.0, -150.0), (40.0, -130.0), (37.8, -122.7), (37.62, -122.38),
]
_SF_LON: List[LatLng] = [  # down the Pacific coast, Panama Canal, Caribbean, north Atlantic, Channel
    (37.62, -122.38), (37.0, -123.8), (33.0, -121.5), (26.0, -116.5), (22.0, -112.5), (12.0, -100.0), (7.0, -85.0), (7.6, -80.4),
    (9.0, -79.6), (9.4, -79.8), (13.0, -78.0), (19.5, -74.5), (25.0, -72.0), (35.0, -55.0),
    (45.0, -35.0), (49.0, -15.0), (49.8, -6.0), (50.6, 0.6), (51.5, 0.7), (51.5, -0.35),
]

# Truck corridors on land (the English Channel is crossed by tunnel)
_TIJ_SF: List[LatLng] = [(32.54, -116.97), (34.05, -118.2), (36.7, -119.8), (37.62, -122.38)]
_WRO_LON: List[LatLng] = [
    (51.10, 16.89), (52.5, 13.4), (52.4, 9.7), (51.4, 6.8), (50.85, 4.35), (50.63, 3.06), (50.95, 1.85), (51.1, 1.2), (51.5, -0.35),
]

SEA: Dict[FrozenSet[str], Tuple[str, List[LatLng]]] = {
    frozenset(("sz", "tyo")): ("sz", _SZ_TYO),
    frozenset(("sz", "lon")): ("sz", _SZ_LON),
    frozenset(("sz", "sf")): ("sz", _SZ_SF),
    frozenset(("tyo", "sf")): ("tyo", _TYO_SF),
    frozenset(("sf", "lon")): ("sf", _SF_LON),
}
# Tokyo to London: Tokyo down to the Taiwan Strait (the far part of the Shenzhen-Tokyo lane), then the Suez route
SEA[frozenset(("tyo", "lon"))] = ("tyo", list(reversed(_SZ_TYO[2:])) + _SZ_LON[1:])

ROAD: Dict[FrozenSet[str], Tuple[str, List[LatLng]]] = {
    frozenset(("tij", "sf")): ("tij", _TIJ_SF),
    frozenset(("wro", "lon")): ("wro", _WRO_LON),
}


def lookup(table: Dict[FrozenSet[str], Tuple[str, List[LatLng]]], a: str, b: str):
    """The stored route for a pair, oriented from `a` to `b`, or None."""
    found = table.get(frozenset((a, b)))
    if found is None:
        return None
    origin, points = found
    return list(points) if origin == a else list(reversed(points))
