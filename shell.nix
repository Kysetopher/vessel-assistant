# Dev environment for the assistant app (Tauri 2 + React) on NixOS:  nix-shell  then  npm run tauri dev
{ pkgs ? import <nixpkgs> { } }:
pkgs.mkShell {
  nativeBuildInputs = with pkgs; [ pkg-config cargo rustc nodejs wrapGAppsHook3 ];
  buildInputs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 librsvg openssl dbus glib ];
  shellHook = ''
    export XDG_DATA_DIRS=${pkgs.gsettings-desktop-schemas}/share/gsettings-schemas/${pkgs.gsettings-desktop-schemas.name}:${pkgs.gtk3}/share/gsettings-schemas/${pkgs.gtk3.name}:$XDG_DATA_DIRS
    # WebKitGTK + NVIDIA on Wayland: avoid a blank window
    export WEBKIT_DISABLE_DMABUF_RENDERER=1
  '';
}
