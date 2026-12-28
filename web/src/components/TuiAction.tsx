import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps, NavLink, type NavLinkProps } from "react-router";

export type TuiVariant = "primary" | "secondary" | "subtle" | "danger";

const VARIANT_CLASS: Record<TuiVariant, string> = {
  primary: "tui-action tui-action-primary",
  secondary: "tui-action tui-action-secondary",
  subtle: "tui-action tui-action-subtle",
  danger: "tui-action tui-action-danger",
};

function TuiBracketContent({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="tui-bracket tui-bracket-l" aria-hidden="true">
        [
      </span>
      <span className="tui-label">{children}</span>
      <span className="tui-bracket tui-bracket-r" aria-hidden="true">
        ]
      </span>
    </>
  );
}

interface TuiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: TuiVariant;
  active?: boolean;
  children: ReactNode;
}

export function TuiButton({
  variant = "primary",
  active,
  className = "",
  type = "button",
  children,
  ...rest
}: TuiButtonProps) {
  return (
    <button
      type={type}
      data-active={active ? "true" : undefined}
      className={`${VARIANT_CLASS[variant]} ${className}`.trim()}
      {...rest}
    >
      <TuiBracketContent>{children}</TuiBracketContent>
    </button>
  );
}

interface TuiAnchorProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: TuiVariant;
  active?: boolean;
  children: ReactNode;
}

export function TuiAnchor({
  variant = "secondary",
  active,
  className = "",
  children,
  ...rest
}: TuiAnchorProps) {
  return (
    <a
      data-active={active ? "true" : undefined}
      className={`${VARIANT_CLASS[variant]} ${className}`.trim()}
      {...rest}
    >
      <TuiBracketContent>{children}</TuiBracketContent>
    </a>
  );
}

interface TuiRouterLinkProps extends LinkProps {
  variant?: TuiVariant;
  children: ReactNode;
}

export function TuiRouterLink({
  variant = "primary",
  className = "",
  children,
  ...rest
}: TuiRouterLinkProps) {
  return (
    <Link className={`${VARIANT_CLASS[variant]} ${className}`.trim()} {...rest}>
      <TuiBracketContent>{children}</TuiBracketContent>
    </Link>
  );
}

interface TuiNavLinkProps extends Omit<NavLinkProps, "className" | "children"> {
  className?: string;
  children: ReactNode;
}

export function TuiNavLink({ className = "", children, ...rest }: TuiNavLinkProps) {
  return (
    <NavLink
      className={({ isActive }) =>
        `tui-action ${isActive ? "tui-action-primary bg-[var(--accent-dim)]" : "tui-action-subtle"} ${className}`.trim()
      }
      {...rest}
    >
      <TuiBracketContent>{children}</TuiBracketContent>
    </NavLink>
  );
}
