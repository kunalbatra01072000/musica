// Metro resolves bundled images to an asset module id.
declare module '*.jpg' {
  const asset: number;
  export default asset;
}
