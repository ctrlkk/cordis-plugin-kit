declare module "*.module.css?plugin" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
  export const styles: string;
}
