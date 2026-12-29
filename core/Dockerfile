FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ ./cmd/...

FROM alpine:3.25
RUN adduser -D -u 10001 pulse
COPY --from=build /out/ /usr/local/bin/
USER pulse
CMD ["core"]
