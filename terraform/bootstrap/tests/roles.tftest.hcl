mock_provider "aws" {
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "123456789012" }
  }

  override_data {
    target = data.aws_iam_openid_connect_provider.github
    values = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
  }
}

run "plan_role_trusts_only_this_repos_pull_requests" {
  command = plan

  assert {
    condition = [for s in jsondecode(aws_iam_role.plan.assume_role_policy).Statement : s.Condition.StringEquals] == [{
      "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub" = "repo:vandelay87/akli-infrastructure:pull_request"
    }]
    error_message = "The plan role must trust only pull requests from vandelay87/akli-infrastructure."
  }
}

run "apply_role_trusts_only_this_repos_main_branch" {
  command = plan

  assert {
    condition = [for s in jsondecode(aws_iam_role.apply.assume_role_policy).Statement : s.Condition.StringEquals] == [{
      "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub" = "repo:vandelay87/akli-infrastructure:ref:refs/heads/main"
    }]
    error_message = "The apply role must trust only main on vandelay87/akli-infrastructure."
  }
}

run "plan_role_writes_only_live_lockfiles_and_reads_only_the_origin_secret" {
  command = plan

  assert {
    condition     = aws_iam_role_policy_attachment.plan_read_only.policy_arn == "arn:aws:iam::aws:policy/ReadOnlyAccess"
    error_message = "The plan role must have ReadOnlyAccess."
  }

  assert {
    condition = toset(flatten([for s in jsondecode(aws_iam_role_policy.plan.policy).Statement : s.Resource])) == toset([
      "arn:aws:s3:::akli-terraform-state-123456789012/prod/*.tflock",
      "arn:aws:secretsmanager:eu-west-2:123456789012:secret:paper-plane/origin-verify-??????",
    ])
    error_message = "Beyond ReadOnlyAccess, the plan role may reach only prod's lockfiles and the Paper Plane origin secret."
  }
}

run "apply_role_is_administrator" {
  command = plan

  assert {
    condition     = aws_iam_role_policy_attachment.apply_admin.policy_arn == "arn:aws:iam::aws:policy/AdministratorAccess"
    error_message = "The apply role must have AdministratorAccess."
  }
}
