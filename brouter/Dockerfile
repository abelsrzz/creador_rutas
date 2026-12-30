FROM debian:bookworm-slim AS download
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip && rm -rf /var/lib/apt/lists/*
RUN curl -fsSLo /tmp/brouter.zip https://github.com/abrensch/brouter/releases/download/v1.7.11/brouter-1.7.11.zip \
 && echo "d90c0849020d93bec4e0c194f5904b65b768db7a1af72cac3390d9cde7b2693e  /tmp/brouter.zip" | sha256sum -c - \
 && unzip -q /tmp/brouter.zip -d /tmp && mkdir -p /out/profiles /out/custom \
 && mv /tmp/brouter-1.7.11/brouter-1.7.11-all.jar /out/brouter.jar && mv /tmp/brouter-1.7.11/profiles2/lookups.dat /out/profiles/
COPY rutas.brf profiles.sh /tmp/
RUN sh /tmp/profiles.sh /tmp/rutas.brf /out/profiles

FROM eclipse-temurin:21-jre
COPY --from=download /out /brouter
USER 10001:10001
WORKDIR /tmp
# POST keeps the coordinates out of its request log. The map comes in /segments (see README.md).
CMD ["java", "-Xmx640m", "-DmaxRunningTime=25", "-DusePOSTRequests=true", "-cp", "/brouter/brouter.jar", "btools.server.RouteServer", "/segments", "/brouter/profiles", "/brouter/custom", "17777", "4"]
