# StoneAge 확장 차단 정책 갱신 및 배포

## 주기적인 갱신

프로젝트 루트에서 다음 명령을 실행한다. Node.js 외에 추가 패키지는 필요하지 않다.

```bash
node scripts/audit-extension-marketplace.mjs --update
```

이전 수집이 완료되었으면 offset 0부터 새로 수집한다. 중단된 수집이 있으면 저장된 offset부터 재개한다. 수집 완료 후 기존 정책과 최신 Open VSX 설명을 비교해 서버용 JSON과 검토용 JSON을 생성한다. 수집 오류가 발생하면 기존 서버용 정책 파일은 그대로 유지된다.

| 파일 | 용도 |
| --- | --- |
| `docs/policy/generated/v1/extensions.json` | 서버에 업로드할 정식 형식의 차단 정책 |
| `.build/stoneage-marketplace-audit.json` | 자동 추가 ID, 수동 변경 ID, 남은 검토 후보, 비정상 ID 등 검토 자료 |
| `.build/stoneage-marketplace-catalog.json` | 현재 수집의 원본 메타데이터 및 중단 지점 |
| `.build/stoneage-marketplace-catalog.json.previous` | 직전 완료된 수집 데이터 (새 수집 시작 시 보관) |
| `docs/policy/v1/extensions.json` | SA에 내장된 오프라인 대체 정책 (자동 갱신에서 변경하지 않음) |

갱신 시 내장 정책과 직전 생성 정책 중 버전이 높은 정책을 기준으로 기존 규칙을 유지한다. 새 차단 규칙을 누적하며, 변경된 정책에는 반드시 더 높은 버전을 부여한다. 내용이 같다면 같은 버전과 갱신 시각을 유지한다. 따라서 직전 생성 정책 파일은 삭제하지 않고 보관하며, 내장 정책을 변경할 때에는 버전도 갱신해야 한다. 자동 추출은 설명에 명시된 AI 코딩·자동완성·AI 세션 실행·AI 채팅 기능을 보수적으로 식별한다. 애매한 항목은 검토용 JSON으로 남긴다. 설명만으로 실제 동작을 완전히 판단할 수 없으므로 업로드 전 결과를 검토한다.

## 수동 검토 및 정정

`docs/policy/marketplace-overrides.json`에 예를 들어 다음과 같이 확장 ID로 결정을 저장한다. `allow`는 기존 차단 규칙에서도 명시적으로 제거하며 이후에도 자동 차단하지 않는다. `disable`은 자동 분류에서 누락된 확장을 차단한다. 서로 충돌하는 ID, 중복 ID 및 규격에 맞지 않는 ID는 오류로 처리한다.

```json
{
	"allow": ["example.usage-monitor"],
	"disable": [
		{"id": "example.coding-agent", "reason": "코드 생성 기능 확인"}
	]
}
```

이미 수집이 완료되었다면 네트워크 요청 없이 정책을 다시 생성할 수 있다.

```bash
node scripts/audit-extension-marketplace.mjs --generate
```

수집만 실행하려면 `--collect`, 현재 완료된 수집의 검토 후보를 표준 출력으로 확인하려면 `--audit`를 사용한다. 저장된 수집 결과로 다시 정책을 만들려면 `--generate`, 다음 주기의 신규 수집 및 정책 생성을 함께 하려면 `--update`를 사용한다. 동시에 여러 수집 명령을 실행하지 않는다.

## 서버 배포

`docs/policy/generated/v1/extensions.json`만 정적 HTTPS 서버의 `/v1/extensions.json`에 업로드한다. 검토용 JSON 및 수집 원본은 업로드할 필요가 없다. 생성 시 SA의 정책 스키마, ID 중복, 버전, 최대 응답 크기(256 KiB)를 검사한다. 차단 정책 내용이 잘못되었으면 `marketplace-overrides.json`을 수정하고 `--generate`로 상위 버전의 정정 정책을 생성한다. 서버 주소는 `product.json`의 `stoneAgeExtensionPolicyUrl`에 별도 설정해야 하며, 이 스크립트는 업로드나 SA 실행을 수행하지 않는다.
