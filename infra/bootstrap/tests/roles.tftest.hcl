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
    condition = jsondecode(aws_iam_role.plan.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "repo:vandelay87/akli-infrastructure:pull_request"
        }
      }
    }]
    error_message = "The plan role must trust only pull requests from vandelay87/akli-infrastructure."
  }
}

run "apply_role_trusts_only_this_repos_main_branch" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role.apply.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = "repo:vandelay87/akli-infrastructure:ref:refs/heads/main"
        }
      }
    }]
    error_message = "The apply role must trust only main on vandelay87/akli-infrastructure."
  }
}

run "plan_role_reads_everything_but_writes_only_state_lockfiles" {
  command = plan

  assert {
    condition     = aws_iam_role_policy_attachment.plan_read_only.policy_arn == "arn:aws:iam::aws:policy/ReadOnlyAccess"
    error_message = "The plan role must have ReadOnlyAccess."
  }

  assert {
    condition = jsondecode(aws_iam_role_policy.plan.policy).Statement == [
      {
        Sid      = "StateLockfiles"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:DeleteObject"]
        Resource = "arn:aws:s3:::akli-terraform-state-123456789012/*.tflock"
      },
      {
        Sid      = "PaperPlaneOriginSecret"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = "arn:aws:secretsmanager:eu-west-2:123456789012:secret:paper-plane/origin-verify-??????"
      },
    ]
    error_message = "The plan role may write only the state bucket's lockfiles and read only the Paper Plane origin secret."
  }
}

run "apply_role_is_administrator" {
  command = plan

  assert {
    condition     = aws_iam_role_policy_attachment.apply_admin.policy_arn == "arn:aws:iam::aws:policy/AdministratorAccess"
    error_message = "The apply role must have AdministratorAccess."
  }
}
