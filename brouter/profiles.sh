#!/bin/sh
# Usage: profiles.sh <rutas.brf> <output folder>
set -eu
sport=0
# Only running and walking go equally well on tarmac and on dirt: the rest already say which.
for name in run road mtb gravel hike walk; do
  case $name in run | walk) surfaces="any paved dirt" ;; *) surfaces=any ;; esac
  for avoid in 0 1; do
    hills=0
    for climb in any flat steep; do
      ground=0
      for surface in $surfaces; do
        sed "s/@SPORT@/$sport/; s/@AVOID@/$avoid/; s/@HILLS@/$hills/; s/@GROUND@/$ground/" "$1" > "$2/$name-$avoid-$climb-$surface.brf"
        ground=$((ground + 1))
      done
      hills=$((hills + 1))
    done
  done
  sport=$((sport + 1))
done
